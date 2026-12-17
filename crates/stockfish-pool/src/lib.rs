use chess_core::{Game, fen, legal};
use serde::{Deserialize, Serialize};
use std::{
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{Mutex, mpsc, oneshot},
    time::{Instant, timeout, timeout_at},
};
pub const ENGINE: &str = "Stockfish 15.1";
#[derive(thiserror::Error, Debug)]
pub enum Failure {
    #[error("engine unavailable")]
    Unavailable,
    #[error("engine saturated")]
    Busy,
    #[error("engine deadline")]
    Timeout,
    #[error("unexpected UCI response")]
    Protocol,
    #[error("engine I/O")]
    Io(#[from] std::io::Error),
}
type Result<T> = std::result::Result<T, Failure>;
#[derive(Clone, Debug)]
pub struct Options {
    pub path: String,
    pub workers: usize,
    pub threads: usize,
    pub hash_mb: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Line {
    pub mv: String,
    pub cp: i32,
    pub mate: Option<i32>,
    pub depth: u32,
    pub wdl: Option<[u32; 3]>,
    pub bound: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Search {
    pub best: String,
    pub lines: Vec<Line>,
    pub elapsed_ms: u64,
    pub stopped: bool,
}
#[derive(Default)]
pub struct Stats {
    pub healthy: AtomicUsize,
    pub active: AtomicUsize,
    pub failures: AtomicUsize,
}
struct Request {
    position: String,
    forced: Option<String>,
    deadline: Instant,
    pv: usize,
    nodes: Option<u32>,
    reply: oneshot::Sender<Result<Search>>,
}
#[derive(Clone)]
pub struct Pool {
    tx: mpsc::Sender<Request>,
    pub stats: Arc<Stats>,
}
impl Pool {
    pub async fn new(opts: Options) -> Result<Self> {
        if !(1..=4).contains(&opts.workers)
            || !(1..=4).contains(&opts.threads)
            || opts.threads * opts.workers > 8
            || !(4..=256).contains(&opts.hash_mb)
        {
            return Err(Failure::Unavailable);
        }
        let (tx, rx) = mpsc::channel(opts.workers * 2);
        let rx = Arc::new(Mutex::new(rx));
        let stats = Arc::new(Stats::default());
        let mut engines = Vec::new();
        for _ in 0..opts.workers {
            engines.push(Engine::open(&opts).await?)
        }
        for engine in engines {
            stats.healthy.fetch_add(1, Relaxed);
            tokio::spawn(worker(engine, opts.clone(), rx.clone(), stats.clone()));
        }
        Ok(Self { tx, stats })
    }
    pub fn queued(&self) -> usize {
        self.tx.max_capacity() - self.tx.capacity()
    }
    pub async fn search(
        &self,
        g: &Game,
        deadline: Instant,
        pv: usize,
        forced: Option<&str>,
        nodes: Option<u32>,
    ) -> Result<Search> {
        if g.end().is_some() || forced.is_some_and(|s| legal(&g.pos, s).is_err()) {
            return Err(Failure::Protocol);
        }
        let mut position = format!("position fen {}", fen(g.history.first().unwrap_or(&g.pos)));
        if !g.moves.is_empty() {
            position.push_str(" moves");
            for ply in &g.moves {
                if ply.uci.len() > 5 || !ply.uci.bytes().all(|c| c.is_ascii_alphanumeric()) {
                    return Err(Failure::Protocol);
                }
                position.push(' ');
                position.push_str(&ply.uci);
            }
        }
        let (reply, rx) = oneshot::channel();
        self.tx
            .try_send(Request {
                position,
                deadline,
                pv: pv.clamp(1, 8),
                forced: forced.map(String::from),
                reply,
                nodes,
            })
            .map_err(|_| Failure::Busy)?;
        let result = timeout_at(deadline, rx)
            .await
            .map_err(|_| Failure::Timeout)?
            .map_err(|_| Failure::Unavailable)??;
        if legal(&g.pos, &result.best).is_err()
            || result.lines.iter().any(|l| legal(&g.pos, &l.mv).is_err())
            || forced.is_some_and(|m| result.best != m)
        {
            return Err(Failure::Protocol);
        }
        Ok(result)
    }
}
async fn worker(
    mut engine: Engine,
    opts: Options,
    rx: Arc<Mutex<mpsc::Receiver<Request>>>,
    stats: Arc<Stats>,
) {
    loop {
        let next = { rx.lock().await.recv().await };
        let Some(mut req) = next else { break };
        if req.reply.is_closed() || req.deadline <= Instant::now() {
            continue;
        }
        stats.active.fetch_add(1, Relaxed);
        let result = timeout_at(
            req.deadline + Duration::from_millis(200),
            engine.run(&mut req),
        )
        .await
        .unwrap_or(Err(Failure::Timeout));
        stats.active.fetch_sub(1, Relaxed);
        let broken = result.is_err();
        let _ = req.reply.send(result);
        if broken {
            stats.failures.fetch_add(1, Relaxed);
            stats.healthy.fetch_sub(1, Relaxed);
            let _ = engine.child.kill().await;
            loop {
                match Engine::open(&opts).await {
                    Ok(new) => {
                        engine = new;
                        break;
                    }
                    Err(_) => {
                        tracing::error!("Stockfish restart failed");
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        if rx.try_lock().is_ok_and(|r| r.is_closed()) {
                            return;
                        }
                    }
                }
            }
            stats.healthy.fetch_add(1, Relaxed);
        }
    }
    let _ = engine.send("quit").await;
    let _ = timeout(Duration::from_millis(500), engine.child.wait()).await;
    stats.healthy.fetch_sub(1, Relaxed);
}
struct Engine {
    child: Child,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
}
impl Engine {
    async fn send(&mut self, line: &str) -> Result<()> {
        self.input.write_all(line.as_bytes()).await?;
        self.input.write_all(b"\n").await?;
        self.input.flush().await?;
        Ok(())
    }
    async fn line(&mut self) -> Result<String> {
        self.output.next_line().await?.ok_or(Failure::Protocol)
    }
    async fn ready(&mut self) -> Result<()> {
        self.send("isready").await?;
        while self.line().await? != "readyok" {}
        Ok(())
    }
    async fn open(opts: &Options) -> Result<Self> {
        let mut child = Command::new(&opts.path)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let mut e = Self {
            input: child.stdin.take().ok_or(Failure::Unavailable)?,
            output: BufReader::new(child.stdout.take().ok_or(Failure::Unavailable)?).lines(),
            child,
        };
        timeout(Duration::from_secs(8), async {
            e.send("uci").await?;
            let mut verified = false;
            let mut network = false;
            let mut wdl = false;
            loop {
                let line = e.line().await?;
                if line == "uciok" {
                    break;
                }
                if line == format!("id name {ENGINE}") {
                    verified = true
                }
                if line == "option name EvalFile type string default nn-ad9b42354671.nnue" {
                    network = true;
                }
                if line.starts_with("option name UCI_ShowWDL ") {
                    wdl = true
                }
            }
            if !verified || !network {
                return Err(Failure::Protocol);
            }
            e.send(&format!("setoption name Threads value {}", opts.threads))
                .await?;
            e.send(&format!("setoption name Hash value {}", opts.hash_mb))
                .await?;
            if wdl {
                e.send("setoption name UCI_ShowWDL value true").await?
            }
            e.ready().await?;
            Ok(e)
        })
        .await
        .map_err(|_| Failure::Timeout)?
    }
    async fn run(&mut self, r: &mut Request) -> Result<Search> {
        let start = Instant::now();
        if r.nodes.is_some() {
            self.send("ucinewgame").await?
        }
        self.send(&format!("setoption name MultiPV value {}", r.pv))
            .await?;
        self.ready().await?;
        self.send(&r.position).await?;
        let remaining = r
            .deadline
            .saturating_duration_since(Instant::now())
            .as_millis();
        let limit = match r.nodes {
            Some(n) => format!("nodes {n}"),
            None => format!("movetime {}", (remaining * 8 / 10).max(1)),
        };
        let filter = r
            .forced
            .as_ref()
            .map(|m| format!(" searchmoves {m}"))
            .unwrap_or_default();
        self.send(&format!("go {limit}{filter}")).await?;
        let mut lines = vec![None; r.pv];
        let mut stopped = false;
        let stop = r
            .deadline
            .checked_sub(Duration::from_millis(5))
            .unwrap_or(start);
        loop {
            let line = tokio::select! {
            _=r.reply.closed(),if !stopped=>None,
            _=tokio::time::sleep_until(stop),if !stopped=>None,
            line=self.line()=>Some(line?),
            };
            let Some(line) = line else {
                self.send("stop").await?;
                stopped = true;
                continue;
            };
            if let Some(best) = line.strip_prefix("bestmove ") {
                let best = best
                    .split_whitespace()
                    .next()
                    .ok_or(Failure::Protocol)?
                    .to_string();
                let mut lines: Vec<Line> = lines.into_iter().flatten().collect();
                lines.sort_by_key(|l| l.mv != best);
                lines.dedup_by(|a, b| a.mv == b.mv);
                return Ok(Search {
                    best,
                    lines,
                    elapsed_ms: start.elapsed().as_millis() as u64,
                    stopped,
                });
            }
            if let Some((idx, l)) = info(&line)
                && let Some(slot) = lines.get_mut(idx)
            {
                *slot = Some(l)
            }
        }
    }
}
fn info(s: &str) -> Option<(usize, Line)> {
    if !s.starts_with("info depth ") {
        return None;
    }
    let parts: Vec<_> = s.split_whitespace().collect();
    let index = |k: &str| parts.iter().position(|v| *v == k).map(|p| p + 1);
    let get = |i: usize| parts.get(i).copied();
    let depth = get(index("depth")?)?.parse().ok()?;
    let pv = get(index("multipv")?)?
        .parse::<usize>()
        .ok()?
        .checked_sub(1)?;
    let i = index("score")?;
    let v = get(i + 1)?.parse::<i32>().ok()?;
    let mate = (get(i)? == "mate").then_some(v);
    let cp = mate.map_or(v, |n| n.signum() * (30000 - n.abs().min(999)));
    let wdl = index("wdl").and_then(|i| {
        Some([
            get(i)?.parse().ok()?,
            get(i + 1)?.parse().ok()?,
            get(i + 2)?.parse().ok()?,
        ])
    });
    Some((
        pv,
        Line {
            mv: get(index("pv")?)?.to_owned(),
            cp,
            mate,
            depth,
            wdl,
            bound: parts
                .iter()
                .find(|t| **t == "upperbound" || **t == "lowerbound")
                .map(|v| v.to_string()),
        },
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scores() -> Result<()> {
        let (_, s) = info("info depth 16 multipv 1 score mate -2 wdl 0 0 1000 pv b2c3")
            .ok_or(Failure::Protocol)?;
        assert_eq!(s.cp, -29998);
        assert_eq!(s.wdl, Some([0, 0, 1000]));
        Ok(())
    }
    #[tokio::test]
    #[ignore = "requires Stockfish 15.1"]
    async fn cancellation_and_reuse() -> Result<()> {
        let pool = Pool::new(Options {
            path: std::env::var("STOCKFISH").unwrap_or_else(|_| "/usr/games/stockfish".into()),
            workers: 1,
            threads: 1,
            hash_mb: 8,
        })
        .await?;
        let g = Game::default();
        let deadline = || Instant::now() + Duration::from_secs(2);
        assert!(
            timeout(
                Duration::from_millis(30),
                pool.search(&g, deadline(), 3, None, None)
            )
            .await
            .is_err()
        );
        let mut g2 = Game::default();
        g2.play("e2e4").map_err(|_| Failure::Protocol)?;
        let s = pool.search(&g2, deadline(), 3, None, Some(5000)).await?;
        assert_eq!(s.lines.len(), 3);
        assert!(legal(&g2.pos, &s.best).is_ok());
        assert_eq!(
            pool.search(&g2, deadline(), 1, Some("e7e5"), Some(1000))
                .await?
                .best,
            "e7e5"
        );
        Ok(())
    }
}
