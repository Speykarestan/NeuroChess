mod output;
mod source;
use anyhow::{Context, Result, ensure};
use chess_core::{Game, Mainline, Reader, evaluation::VERSION};
use engine_orchestrator::{
    dataset::{Dataset, speed},
    study,
};
use output::click;
use persistence::hash;
use rayon::prelude::*;
use reqwest::Client;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    env,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use stockfish_pool::{Options, Pool};
use tokio::sync::mpsc;
use uuid::Uuid;

struct Record {
    index: i64,
    digest: String,
    rating: [u16; 2],
    speed: &'static str,
    game: Game,
}
fn select(game: Game, cfg: &Dataset, index: i64) -> Option<Record> {
    let tag = |key: &str| game.tags.get(key).map(String::as_str);
    let rating = [
        tag("WhiteElo")?.parse().ok()?,
        tag("BlackElo")?.parse().ok()?,
    ];
    let speed = speed(tag("TimeControl")?)?;
    if cfg.time_control != "any" && speed != cfg.time_control
        || rating
            .iter()
            .any(|r| !(cfg.min_rating..=cfg.max_rating).contains(r))
        || !matches!(game.result.as_str(), "1-0" | "0-1" | "1/2-1/2")
        || game.moves.len() > 512
        || game.tags.contains_key("FEN")
    {
        return None;
    }
    let digest = hash(format!(
        "{}|{}",
        tag("Site")?,
        game.moves
            .iter()
            .map(|m| m.uci.as_str())
            .collect::<String>()
    ));
    let bucket = u32::from_str_radix(&digest[..8], 16).ok()?;
    if (bucket % 5 == 0) != (cfg.split == "holdout")
        || (bucket / 5) % 100 >= u32::from(cfg.sample_percent)
    {
        return None;
    }
    Some(Record {
        game,
        rating,
        speed,
        index,
        digest,
    })
}
fn stream(
    path: PathBuf,
    cfg: Dataset,
    checkpoint: i64,
    tx: mpsc::Sender<(i64, Vec<Record>)>,
) -> Result<()> {
    let raw = std::fs::File::open(path)?;
    let mut decoder = zstd::Decoder::new(raw)?;
    decoder.window_log_max(29)?;
    let limit = 800_000_000_000;
    let mut reader = Reader::new(decoder.take(limit));
    let mut index = 0;
    let threads = rayon::ThreadPoolBuilder::new().num_threads(2).build()?;
    loop {
        let mut batch = Vec::new();
        for _ in 0..32 {
            if tx.is_closed() {
                return Ok(());
            }
            let Some(g) = reader.read_game(&mut Mainline)? else {
                break;
            };
            index += 1;
            if index > checkpoint
                && let Ok(g) = g
            {
                batch.push((g, index))
            }
        }
        let rows = threads.install(|| {
            batch
                .into_par_iter()
                .filter_map(|(g, i)| select(g, &cfg, i))
                .collect()
        });
        if index > checkpoint && tx.blocking_send((index, rows)).is_err() {
            return Ok(());
        }
        if index % 32 != 0 || index == 0 {
            break;
        }
        // A complete last batch is followed by an explicit EOF probe.
        if !reader.has_more()? {
            break;
        }
    }
    ensure!(
        reader.into_inner().limit() > 0,
        "decompression limit reached"
    );
    Ok(())
}
async fn summary(client: &Client, id: Uuid) -> Result<Value> {
    let query = format!(
        "SELECT intDiv(rating,200)*200 AS band,speed,phase,label,count() AS n,avg(loss) AS acpl,avg(accuracy) AS accuracy FROM evaluations FINAL WHERE job='{id}' GROUP BY band,speed,phase,label ORDER BY n DESC LIMIT 10000 SETTINGS output_format_json_quote_64bit_integers=0 FORMAT JSONEachRow"
    );
    let data = click(client, &query, String::new()).await?;
    let groups: Vec<Value> = data
        .lines()
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()?;
    let query = format!(
        "SELECT result,uniqExact(game) AS n FROM evaluations FINAL WHERE job='{id}' GROUP BY result SETTINGS output_format_json_quote_64bit_integers=0 FORMAT JSONEachRow"
    );
    let results = click(client, &query, String::new())
        .await?
        .lines()
        .map(serde_json::from_str::<Value>)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(
        json!({"groups":groups,"results":results,"classifier":VERSION,"parser":"pgn-reader-0.29","engine":stockfish_pool::ENGINE,"nodes":1500}),
    )
}
async fn process(
    db: &PgPool,
    client: &Client,
    pool: &Pool,
    root: &Path,
    id: Uuid,
    cfg: Dataset,
    checkpoint: i64,
) -> Result<()> {
    let path = source::acquire(client, db, id, &cfg, root).await?;
    let dest = root.join(id.to_string());
    tokio::fs::create_dir_all(&dest).await?;
    let (tx, mut rx) = mpsc::channel(2);
    let limit = i64::from(cfg.max_games);
    let split = cfg.split.clone();
    let read = tokio::task::spawn_blocking(move || stream(path, cfg, checkpoint, tx));
    let mut n: i64 = sqlx::query_scalar("SELECT games FROM jobs WHERE id=$1")
        .bind(id)
        .fetch_one(db)
        .await?;
    'stream: while let Some((index, batch)) = rx.recv().await {
        for r in batch {
            if n >= limit {
                break 'stream;
            }
            let skip: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM ingested WHERE job=$1 AND digest=$2)",
            )
            .bind(id)
            .bind(&r.digest)
            .fetch_one(db)
            .await?;
            if skip {
                continue;
            }
            let opening = r.game.opening().map(|o| o.name).unwrap_or("Unclassified");
            let review = study::analyze(pool, &r.game, 1500).await?;
            let rows:Vec<_>=review.iter().map(|m|json!({"job":id,"game":r.digest,"ply":m.ply,"rating":r.rating[(m.ply-1)%2],"speed":r.speed,"phase":m.phase,"opening":opening,"result":r.game.result,"uci":m.uci,"label":m.quality.label,"loss":m.quality.loss_cp,"accuracy":m.quality.accuracy,"version":VERSION,"split":split})).collect();
            let body = rows
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n");
            let out = dest.join(format!("{}.parquet", r.digest));
            tokio::task::spawn_blocking(move || output::parquet(&out, &rows)).await??;
            click(client, "INSERT INTO evaluations FORMAT JSONEachRow", body).await?;
            let mut transaction = db.begin().await?;
            sqlx::query("INSERT INTO ingested VALUES ($1,$2)")
                .bind(id)
                .bind(&r.digest)
                .execute(&mut *transaction)
                .await?;
            let updated=sqlx::query("UPDATE jobs SET games=games+1,moves=moves+$3,checkpoint=$2,updated_at=now() WHERE id=$1 AND state='processing'").bind(id).bind(r.index).bind(review.len() as i64).execute(&mut *transaction).await?;
            ensure!(updated.rows_affected() == 1, "interrupted");
            transaction.commit().await?;
            n += 1;
        }
        let updated = sqlx::query(
            "UPDATE jobs SET checkpoint=$2,updated_at=now() WHERE id=$1 AND state='processing'",
        )
        .bind(id)
        .bind(index)
        .execute(db)
        .await?;
        ensure!(updated.rows_affected() == 1, "interrupted");
        if n >= limit {
            break;
        }
    }
    drop(rx);
    read.await??;
    let result = summary(client, id).await?;
    sqlx::query("UPDATE jobs SET state='complete',summary=$2,updated_at=now() WHERE id=$1 AND state='processing'").bind(id).bind(result).execute(db).await?;
    Ok(())
}
#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    persistence::logs();
    let db = persistence::database().await?;
    if env::args().nth(1).as_deref() == Some("probe") {
        let owns_lock: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory'
             AND classid=0 AND objid=710528 AND granted)",
        )
        .fetch_one(&db)
        .await?;
        ensure!(owns_lock, "no active worker");
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        click(&client, "SELECT 1 FROM evaluations LIMIT 0", String::new()).await?;
        return Ok(());
    }

    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let shutdown = async {
        #[cfg(unix)]
        tokio::select! {
            _ = terminate.recv() => (),
            _ = tokio::signal::ctrl_c() => (),
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
    };
    tokio::select! {
        result = run(&db) => return result,
        () = shutdown => tracing::info!("stopping worker at the last durable checkpoint"),
    }
    // Dropping the receiver stops the bounded PGN reader. Pool senders are
    // dropped too, so workers can drain searches and send UCI quit.
    db.close().await;
    tokio::time::sleep(Duration::from_millis(650)).await;
    Ok(())
}

async fn run(db: &PgPool) -> Result<()> {
    let mut lock = db.acquire().await?;
    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock(710528)")
        .fetch_one(&mut *lock)
        .await?;
    ensure!(acquired, "offline worker already running");
    let root = PathBuf::from(env::var("DATASET_DIR").unwrap_or("/datasets".into()));
    tokio::fs::create_dir_all(&root).await?;
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    click(&client, output::TABLE, String::new()).await?;
    let pool = Pool::new(Options {
        path: env::var("STOCKFISH").unwrap_or("/usr/games/stockfish".into()),
        workers: 1,
        threads: 1,
        hash_mb: 16,
    })
    .await?;
    sqlx::query("UPDATE jobs SET state='queued' WHERE state IN ('downloading','processing')")
        .execute(db)
        .await?;
    loop {
        let job:Option<(Uuid,Value,i64)>=sqlx::query_as("UPDATE jobs SET state='downloading',error=NULL,updated_at=now() WHERE id=(SELECT id FROM jobs WHERE state='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id,config,checkpoint").fetch_optional(&mut *lock).await?;
        if let Some((id, config, checkpoint)) = job {
            let cfg = serde_json::from_value(config).context("invalid job")?;
            tracing::info!(%id,"processing archive");
            if let Err(e) = process(db, &client, &pool, &root, id, cfg, checkpoint).await {
                tracing::warn!(%id,error=%e,"processing stopped");
                sqlx::query("UPDATE jobs SET state='failed',error=$2,updated_at=now() WHERE id=$1 AND state IN ('downloading','processing')").bind(id).bind(if e.to_string().contains("checksum"){"Checksum mismatch"}else{"Processing failed. Check worker logs."}).execute(db).await?;
            }
        } else {
            tokio::time::sleep(Duration::from_secs(2)).await
        }
    }
}
