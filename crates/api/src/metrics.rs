use super::*;
use axum::{extract::Request, middleware::Next};
use std::{
    collections::VecDeque,
    sync::{
        Mutex as StdMutex,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Instant,
};
use sysinfo::{ProcessesToUpdate, System};
const BUCKETS: [u64; 9] = [10, 25, 50, 100, 250, 500, 800, 1000, 2500];
#[derive(Default)]
pub struct Metrics {
    latencies: StdMutex<VecDeque<u64>>,
    total: AtomicU64,
    errors: AtomicU64,
    ms: AtomicU64,
    buckets: [AtomicU64; 9],
    cpu: AtomicU64,
    memory: AtomicU64,
    cold_ms: u64,
    admission: Option<Semaphore>,
}
impl Metrics {
    pub fn start(cold: Duration) -> Arc<Self> {
        let m = Arc::new(Self {
            cold_ms: cold.as_millis() as u64,
            admission: Some(Semaphore::new(48)),
            ..Self::default()
        });
        let weak = Arc::downgrade(&m);
        std::thread::spawn(move || {
            let mut sys = System::new();
            while let Some(m) = weak.upgrade() {
                if let Ok(pid) = sysinfo::get_current_pid() {
                    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
                    if let Some(p) = sys.process(pid) {
                        m.cpu.store((p.cpu_usage() * 100.) as u64, Relaxed);
                        m.memory.store(p.memory(), Relaxed);
                    }
                }
                drop(m);
                std::thread::sleep(Duration::from_secs(3))
            }
        });
        m
    }
    fn record(&self, ms: u64, error: bool) {
        self.total.fetch_add(1, Relaxed);
        self.ms.fetch_add(ms, Relaxed);
        if error {
            self.errors.fetch_add(1, Relaxed);
        }
        for (idx, bound) in BUCKETS.iter().enumerate() {
            if ms <= *bound {
                self.buckets[idx].fetch_add(1, Relaxed);
            }
        }
        if let Ok(mut v) = self.latencies.lock() {
            if v.len() >= 1024 {
                v.pop_front();
            }
            v.push_back(ms);
        }
    }
}
pub fn percentiles(mut v: Vec<u64>) -> [Option<u64>; 3] {
    v.sort_unstable();
    [50, 95, 99].map(|q| {
        v.get((v.len() * q).div_ceil(100).saturating_sub(1))
            .copied()
    })
}
pub async fn observe(State(s): State<App>, mut req: Request, next: Next) -> Response {
    let start = Instant::now();
    let id = Uuid::new_v4();
    req.extensions_mut().insert(id);
    let path = req.uri().path().to_owned();
    let limit = match path.as_str() {
        "/api/v1/calibration" => 600,
        "/api/v1/analysis" | "/api/v1/benchmarks" => 120,
        "/api/v1/datasets" | "/api/v1/config" => 35,
        _ => 6,
    };
    let mut res = if let Some(_permit) = s
        .metrics
        .admission
        .as_ref()
        .and_then(|a| a.try_acquire().ok())
    {
        tokio::time::timeout(Duration::from_secs(limit), next.run(req))
            .await
            .unwrap_or_else(|_| Fault(StatusCode::GATEWAY_TIMEOUT, "deadline").into_response())
    } else {
        BUSY.into_response()
    };
    let status = res.status();
    if status.is_client_error()
        && res
            .headers()
            .get("content-type")
            .is_none_or(|h| h != "application/json")
    {
        res = Fault(status, "invalid_request").into_response();
    }
    if let Ok(v) = HeaderValue::from_str(&id.to_string()) {
        res.headers_mut().insert("x-request-id", v);
    }
    res.headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    res.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    let elapsed = start.elapsed().as_millis() as u64;
    if !path.ends_with("/metrics") && !path.ends_with("/ready") && !path.ends_with("/health") {
        s.metrics.record(elapsed, status.is_server_error());
        tracing::info!(%id,status=status.as_u16(),elapsed_ms=elapsed,"http");
    }
    res
}

async fn snapshot(s: &App) -> Result<Value, Fault> {
    let rt = s.runtime().await;
    let (games,moves,jobs,failed,profiles):(i64,i64,i64,i64,i64)=sqlx::query_as("SELECT coalesce(sum(games),0)::bigint,coalesce(sum(moves),0)::bigint,count(*) FILTER(WHERE state IN ('queued','downloading','processing')),count(*) FILTER(WHERE state='failed'),(SELECT count(distinct name) FROM snapshots WHERE kind='rating') FROM jobs").fetch_one(&s.db).await?;
    let m = &s.metrics;
    let c = &rt.metrics;
    let p = &rt.pool.stats;
    let [p50, p95, p99] = percentiles(
        m.latencies
            .lock()
            .map_err(|_| DOWN)?
            .iter()
            .copied()
            .collect(),
    );
    let redis = s.shared.ping().await;
    let clickhouse = if let Ok(url) = env::var("CLICKHOUSE_URL") {
        s.client
            .get(format!("{url}ping"))
            .timeout(Duration::from_millis(400))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
    } else {
        false
    };
    Ok(json!({
    "model":rt.config.model,"version":rt.version,"stockfish":stockfish_pool::ENGINE,"healthy":p.healthy.load(Relaxed),"workers":rt.config.workers,
    "active":p.active.load(Relaxed),"queue":rt.pool.queued(),"engine_failures":p.failures.load(Relaxed),
    "cache_hits":c.hits.load(Relaxed),"cache_misses":c.misses.load(Relaxed),"redis_hits":c.l2_hits.load(Relaxed),
    "inference_us":c.inference_us.load(Relaxed),"search_ms":c.search_ms.load(Relaxed),"decisions":c.decisions.load(Relaxed),
    "timeouts":c.timeouts.load(Relaxed),"fallbacks":c.fallbacks.load(Relaxed),"requests":m.total.load(Relaxed),"errors":m.errors.load(Relaxed),
    "p50":p50,"p95":p95,"p99":p99,"cold_ms":m.cold_ms,"cpu":m.cpu.load(Relaxed) as f64/100.,"rss":m.memory.load(Relaxed),
    "games":games,"moves":moves,"jobs":jobs,"failed_jobs":failed,"ratings":profiles,"redis":redis,"clickhouse":clickhouse,"postgres":true
    }))
}
#[utoipa::path(get,path="/api/v1/status",responses((status=200,body=Object)))]
pub async fn status(State(s): State<App>) -> Reply {
    Ok(Json(snapshot(&s).await?))
}
#[utoipa::path(get,path="/api/v1/metrics",responses((status=200,body=String)))]
pub async fn prom(State(s): State<App>) -> Result<String, Fault> {
    use std::fmt::Write;
    let data = snapshot(&s).await?;
    let mut out = String::new();
    for (key, value) in data.as_object().ok_or(DOWN)? {
        if value.is_number() {
            let _ = writeln!(out, "neurochess_{key} {value}");
        }
        if let Some(up) = value.as_bool() {
            let _ = writeln!(out, "neurochess_{key} {}", u8::from(up));
        }
    }
    let m = &s.metrics;
    out.push_str("# TYPE neurochess_request_ms histogram\n");
    for (i, bound) in BUCKETS.iter().enumerate() {
        let _ = writeln!(
            out,
            "neurochess_request_ms_bucket{{le=\"{bound}\"}} {}",
            m.buckets[i].load(Relaxed)
        );
    }
    let _ = writeln!(
        out,
        "neurochess_request_ms_bucket{{le=\"+Inf\"}} {}\nneurochess_request_ms_count {}\nneurochess_request_ms_sum {}",
        m.total.load(Relaxed),
        m.total.load(Relaxed),
        m.ms.load(Relaxed)
    );
    Ok(out)
}
#[test]
fn percentile_rank() {
    assert_eq!(
        percentiles((1..=100).collect()),
        [Some(50), Some(95), Some(99)]
    );
}
