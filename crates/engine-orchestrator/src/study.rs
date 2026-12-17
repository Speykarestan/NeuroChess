use anyhow::{Context as _, Result, ensure};
use chess_core::{
    Game, Position, book,
    evaluation::{Quality, classify},
    legal, phase,
};
use serde::{Deserialize, Serialize};
use stockfish_pool::Pool;
use tokio::time::{Duration, Instant};
use utoipa::ToSchema;
#[derive(Clone, Serialize, Deserialize, ToSchema)]
pub struct Review {
    pub ply: usize,
    pub san: String,
    pub uci: String,
    pub phase: String,
    pub best: String,
    pub best_cp: i32,
    pub played_cp: i32,
    pub mate: Option<i32>,
    pub depth: u32,
    pub quality: Quality,
}
pub async fn evaluate(pool: &Pool, g: &Game, mv: &str, nodes: u32) -> Result<Review> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut after = g.clone();
    after.play(mv)?;
    let result = pool.search(g, deadline, 2, None, Some(nodes)).await?;
    ensure!(!result.stopped, "analysis timed out");
    let best = result
        .lines
        .iter()
        .find(|l| l.mv == result.best)
        .context("no best score")?;
    let extra;
    let played = if let Some(line) = result
        .lines
        .iter()
        .find(|l| l.mv == mv && (l.bound.is_none() || l.mv == result.best))
    {
        line
    } else {
        extra = pool.search(g, deadline, 1, Some(mv), Some(nodes)).await?;
        ensure!(!extra.stopped, "move timed out");
        extra.lines.first().context("missing played score")?
    };
    let m = legal(&g.pos, mv)?;
    let sacrifice = matches!(m.role(), chess_core::Role::Rook | chess_core::Role::Queen)
        && !m.is_capture()
        && !m.is_castle()
        && after
            .pos
            .legal_moves()
            .iter()
            .any(|r| r.to() == m.to() && r.is_capture());
    let gap = result
        .lines
        .iter()
        .find(|l| l.mv != best.mv)
        .map_or(0, |l| best.cp - l.cp);
    let quality = classify(
        best.cp,
        played.cp,
        gap,
        mv == result.best,
        sacrifice,
        book(&after.pos).is_some(),
    );
    Ok(Review {
        ply: after.moves.len(),
        san: after.moves.last().context("missing move")?.san.clone(),
        uci: mv.into(),
        phase: phase(&g.pos, g.moves.len()).into(),
        best: result.best.clone(),
        best_cp: best.cp,
        played_cp: played.cp,
        mate: played.mate,
        depth: played.depth,
        quality,
    })
}
pub async fn analyze(pool: &Pool, g: &Game, nodes: u32) -> Result<Vec<Review>> {
    let mut cursor = Game {
        pos: g.history.first().context("empty game")?.clone(),
        ..Game::default()
    };
    let mut rows = Vec::new();
    for ply in &g.moves {
        rows.push(evaluate(pool, &cursor, &ply.uci, nodes).await?);
        cursor.play(&ply.uci)?;
    }
    Ok(rows)
}
