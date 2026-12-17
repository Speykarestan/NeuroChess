use anyhow::{Context, Result, ensure};
use engine_orchestrator::dataset::{BASE, Dataset, checksums};
use reqwest::{Client, StatusCode, header};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;
const LIMIT: u64 = 100_000_000_000;
pub async fn acquire(
    client: &Client,
    db: &PgPool,
    id: Uuid,
    cfg: &Dataset,
    root: &Path,
) -> Result<PathBuf> {
    ensure!(cfg.valid(), "invalid filter");
    let saved: Option<String> = sqlx::query_scalar("SELECT sha256 FROM jobs WHERE id=$1")
        .bind(id)
        .fetch_one(db)
        .await?;
    let expected = if let Some(sum) = saved {
        sum
    } else {
        let list = client
            .get(format!("{BASE}/sha256sums.txt"))
            .timeout(Duration::from_secs(30))
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        checksums(&list)
            .into_iter()
            .find(|(m, _)| m == &cfg.month)
            .context("month unavailable")?
            .1
    };
    let path = root.join(format!("{}.pgn.zst", cfg.month));
    let part = path.with_extension("part");
    if !path.exists() {
        let mut size = fs::metadata(&part)
            .await
            .map(|m| m.len())
            .unwrap_or_default();
        let url = format!("{BASE}/lichess_db_standard_rated_{}.pgn.zst", cfg.month);
        let mut response = client
            .get(url)
            .header(header::RANGE, format!("bytes={size}-"))
            .send()
            .await?;
        if response.status() != StatusCode::RANGE_NOT_SATISFIABLE {
            response = response.error_for_status()?;
            if response.status() == StatusCode::PARTIAL_CONTENT {
                let range = response
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .context("missing range")?
                    .to_str()?;
                ensure!(range.starts_with(&format!("bytes {size}-")), "wrong range");
            } else {
                size = 0
            }
            let mut file = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(size == 0)
                .append(size != 0)
                .open(&part)
                .await?;
            let total = response
                .content_length()
                .and_then(|n| n.checked_add(size))
                .filter(|n| *n <= LIMIT);
            let mut last = 0;
            while let Some(bytes) = response.chunk().await? {
                size += bytes.len() as u64;
                ensure!(size <= LIMIT, "archive exceeds limit");
                file.write_all(&bytes).await?;
                if size - last >= 1_000_000 {
                    let n=sqlx::query("UPDATE jobs SET bytes=$2,total=$3,updated_at=now() WHERE id=$1 AND state='downloading'").bind(id).bind(size as i64).bind(total.map(|v|v as i64)).execute(db).await?;
                    ensure!(n.rows_affected() == 1, "interrupted");
                    last = size;
                }
            }
            file.sync_all().await?;
        }
    }
    let file = if path.exists() {
        path.clone()
    } else {
        part.clone()
    };
    let (size, digest) = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut src = std::fs::File::open(file)?;
        ensure!(src.metadata()?.len() <= LIMIT, "oversize");
        let mut hash = Sha256::new();
        let n = std::io::copy(&mut src, &mut hash)?;
        Ok((n, format!("{:x}", hash.finalize())))
    })
    .await??;
    if digest != expected {
        if !path.exists() {
            fs::rename(&part, root.join(format!("{id}.invalid"))).await?
        }
        anyhow::bail!("checksum mismatch")
    }
    if !path.exists() {
        fs::rename(part, &path).await?
    }
    let n=sqlx::query("UPDATE jobs SET state='processing',bytes=$2,total=$2,sha256=$3,updated_at=now() WHERE id=$1 AND state='downloading'").bind(id).bind(size as i64).bind(digest).execute(db).await?;
    ensure!(n.rows_affected() == 1, "interrupted");
    Ok(path)
}
