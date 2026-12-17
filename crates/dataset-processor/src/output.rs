use anyhow::Result;
use polars_core::prelude::*;
use polars_io::prelude::*;
use reqwest::Client;
use serde_json::Value;
use std::{env, path::Path};
pub async fn click(client: &Client, sql: &str, data: String) -> Result<String> {
    let r = client
        .post(env::var("CLICKHOUSE_URL")?)
        .basic_auth("neuro", Some(env::var("CLICKHOUSE_PASSWORD")?))
        .query(&[("query", sql), ("wait_end_of_query", "1")])
        .header(reqwest::header::CONTENT_LENGTH, data.len())
        .body(data)
        .timeout(std::time::Duration::from_secs(25))
        .send()
        .await?
        .error_for_status()?;
    Ok(r.text().await?)
}
pub const TABLE:&str="CREATE TABLE IF NOT EXISTS evaluations (
 job UUID, game String, ply UInt32, rating UInt16, speed LowCardinality(String), phase LowCardinality(String),
 opening String, result LowCardinality(String), uci String, label LowCardinality(String), loss UInt32,
 accuracy Float64, version LowCardinality(String), split LowCardinality(String)
 ) ENGINE=ReplacingMergeTree ORDER BY (job,game,ply)";
pub fn parquet(path: &Path, rows: &[Value]) -> Result<()> {
    let strings = |key: &str| {
        rows.iter()
            .map(|r| r[key].as_str().unwrap_or_default())
            .collect::<Vec<_>>()
    };
    let numbers = |key: &str| {
        rows.iter()
            .map(|r| r[key].as_i64().unwrap_or_default())
            .collect::<Vec<_>>()
    };
    let mut frame = df!("job"=>strings("job"),"game"=>strings("game"),"ply"=>numbers("ply"),"rating"=>numbers("rating"),
 "speed"=>strings("speed"),"phase"=>strings("phase"),"opening"=>strings("opening"),"result"=>strings("result"),
 "uci"=>strings("uci"),"label"=>strings("label"),"loss"=>numbers("loss"),"accuracy"=>rows.iter().map(|r|r["accuracy"].as_f64().unwrap_or_default()).collect::<Vec<_>>(),
 "version"=>strings("version"),"split"=>strings("split"))?;
    let tmp = path.with_extension("tmp");
    ParquetWriter::new(std::fs::File::create(&tmp)?).finish(&mut frame)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}
