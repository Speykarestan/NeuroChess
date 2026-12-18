pub mod coach;
pub mod study;
use anyhow::{Context as _, Result, ensure};
use chess_core::{
    Game,
    behavior::{Context, Profile, budget},
    fen, legal,
};
use maia_runtime::{Maia, Policy};
use moka::future::Cache;
use persistence::{Shared, hash};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};
use stockfish_pool::{Options, Pool};
use tokio::time::{Instant, timeout_at};
use utoipa::ToSchema;

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub workers: usize,
    pub threads: usize,
    pub hash_mb: usize,
    pub budget_ms: u64,
    pub adaptive: bool,
    pub model: String,
    pub cache_entries: u64,
    pub ttl_seconds: u64,
}
impl Config {
    pub fn valid(&self) -> bool {
        (1..=4).contains(&self.workers)
            && (1..=4).contains(&self.threads)
            && self.workers * self.threads <= 8
            && (4..=256).contains(&self.hash_mb)
            && self.hash_mb * self.workers <= 512
            && (50..=900).contains(&self.budget_ms)
            && (32..=50000).contains(&self.cache_entries)
            && (10..=3600).contains(&self.ttl_seconds)
            && matches!(self.model.as_str(), "rapid" | "blitz")
    }
}
#[derive(Default)]
pub struct Counters {
    pub hits: AtomicU64,
    pub misses: AtomicU64,
    pub l2_hits: AtomicU64,
    pub fallbacks: AtomicU64,
    pub timeouts: AtomicU64,
    pub inference_us: AtomicU64,
    pub search_ms: AtomicU64,
    pub decisions: AtomicU64,
}
pub struct Runtime {
    pub pool: Pool,
    pub model: Maia,
    pub config: Config,
    pub version: i32,
    policy: Cache<String, Arc<Policy>>,
    shared: Shared,
    pub metrics: Arc<Counters>,
}
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct Decision {
    pub uci: String,
    pub elapsed_ms: u64,
    pub depth: Option<u32>,
    pub timeout: bool,
    pub fallback: bool,
    pub engine_version: i32,
    pub model: String,
}
pub struct Player<'a> {
    pub rating: u16,
    pub opponent: u16,
    pub remaining: u64,
    pub increment: u64,
    pub seed: u64,
    pub profile: &'a Profile,
    pub empirical_acpl: Option<f64>,
}
impl Runtime {
    pub async fn load(config: Config, version: i32, shared: Shared) -> Result<Self> {
        ensure!(config.valid(), "invalid engine settings");
        let kind = config.model.clone();
        let model = tokio::task::spawn_blocking(move || {
            let root = std::env::var("MODEL_DIR").unwrap_or("/models".into());
            Maia::load(Path::new(&root), &kind)
        })
        .await??;
        let pool = Pool::new(Options {
            path: std::env::var("STOCKFISH").unwrap_or("/usr/games/stockfish".into()),
            workers: config.workers,
            threads: config.threads,
            hash_mb: config.hash_mb,
        })
        .await?;
        let policy = Cache::builder()
            .max_capacity(config.cache_entries)
            .time_to_live(Duration::from_secs(config.ttl_seconds))
            .build();
        Ok(Self {
            pool,
            model,
            config,
            version,
            policy,
            shared,
            metrics: Arc::default(),
        })
    }
    async fn infer(
        &self,
        g: &Game,
        rating: u16,
        opponent: u16,
        deadline: Instant,
    ) -> Result<Arc<Policy>> {
        let key = format!(
            "neurochess:v1:local:policy:{}:{}",
            self.version,
            hash(format!(
                "{}|{}|{}|{}",
                self.model.sha,
                fen(&g.pos),
                rating,
                opponent
            ))
        );
        if let Some(hit) = self.policy.get(&key).await {
            self.metrics.hits.fetch_add(1, Relaxed);
            return Ok(hit);
        }
        self.metrics.misses.fetch_add(1, Relaxed);
        let value = self
            .policy
            .try_get_with(key.clone(), async {
                if let Ok(Some(json)) =
                    tokio::time::timeout(Duration::from_millis(12), self.shared.get(&key)).await
                    && let Ok(policy) = serde_json::from_str::<Policy>(&json)
                    && !policy.is_empty()
                    && policy.len() <= 256
                    && policy
                        .iter()
                        .all(|(m, p)| legal(&g.pos, m).is_ok() && (0.0..=1.0).contains(p))
                {
                    self.metrics.l2_hits.fetch_add(1, Relaxed);
                    return Ok::<_, maia_runtime::Error>(Arc::new(policy));
                }
                let start = Instant::now();
                let policy = self
                    .model
                    .predict(g.pos.clone(), rating, opponent, deadline)
                    .await?;
                self.metrics
                    .inference_us
                    .fetch_add(start.elapsed().as_micros() as u64, Relaxed);
                if let Ok(json) = serde_json::to_string(&policy) {
                    let ttl = self.config.ttl_seconds;
                    let _ = tokio::time::timeout(
                        Duration::from_millis(10),
                        self.shared
                            .put(&key, &json, ttl + rand::random_range(0..=ttl / 10)),
                    )
                    .await;
                }
                Ok(Arc::new(policy))
            })
            .await?;
        Ok(value)
    }
    pub async fn decide(
        &self,
        g: &Game,
        player: Player<'_>,
        fixed_nodes: Option<u32>,
    ) -> Result<Decision> {
        let start = Instant::now();
        let ms = if fixed_nodes.is_some() {
            3000
        } else {
            budget(
                self.config.budget_ms,
                player.remaining,
                player.increment,
                self.config.adaptive,
            )
        };
        let deadline = start + Duration::from_millis(ms);
        let inference = timeout_at(
            deadline,
            self.infer(g, player.rating, player.opponent, deadline),
        );
        let evaluate = self.pool.search(g, deadline, 4, None, fixed_nodes);
        let (policy, search) = tokio::join!(inference, evaluate);
        let policy = policy.ok().and_then(Result::ok);
        let timed_out = Instant::now() >= deadline || search.as_ref().is_ok_and(|s| s.stopped);
        let search = search.ok();
        if fixed_nodes.is_some() {
            ensure!(
                policy.is_some() && search.is_some() && !timed_out,
                "incomplete tournament calculation"
            )
        }
        let mut losses = vec![];
        let mut depth = None;
        if let Some(s) = &search {
            self.metrics.search_ms.fetch_add(s.elapsed_ms, Relaxed);
            if let Some(first) = s.lines.first() {
                depth = Some(first.depth);
                losses = s
                    .lines
                    .iter()
                    .map(|l| (l.mv.clone(), (first.cp - l.cp).max(0)))
                    .collect();
            }
        }
        let context = Context {
            pos: &g.pos,
            ply: g.moves.len(),
            seed: player.seed,
            profile: player.profile,
            remaining_ms: player.remaining,
            empirical_acpl: player.empirical_acpl,
        };
        let fallback = policy.is_none() || search.is_none();
        let mv = policy
            .and_then(|p| context.sample(&p, &losses))
            .or_else(|| search.map(|s| s.best))
            .or_else(|| {
                use chess_core::Position;
                g.pos.legal_moves().first().copied().map(chess_core::uci)
            })
            .context("no legal reply")?;
        legal(&g.pos, &mv)?;
        self.metrics.decisions.fetch_add(1, Relaxed);
        if fallback {
            self.metrics.fallbacks.fetch_add(1, Relaxed);
        }
        if timed_out {
            self.metrics.timeouts.fetch_add(1, Relaxed);
        }
        Ok(Decision {
            uci: mv,
            elapsed_ms: start.elapsed().as_millis() as u64,
            depth,
            timeout: timed_out,
            fallback,
            engine_version: self.version,
            model: self.config.model.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries() {
        let mut c = Config {
            workers: 1,
            threads: 1,
            hash_mb: 16,
            budget_ms: 400,
            adaptive: true,
            model: "rapid".into(),
            cache_entries: 1500,
            ttl_seconds: 300,
        };
        assert!(c.valid());
        c.workers = usize::MAX;
        assert!(!c.valid());
    }
}
pub mod dataset;
