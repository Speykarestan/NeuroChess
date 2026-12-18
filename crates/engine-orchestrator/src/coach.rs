//! Read-only analysis for the independent board and practice against computer opponents.
use super::Runtime;
use anyhow::{Context, Result, ensure};
use chess_core::{Color, Game, Position, fen, legal, parse};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::time::{Instant, timeout_at};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Bottom {
    White,
    Black,
}
impl Bottom {
    fn color(self) -> Color {
        match self {
            Self::White => Color::White,
            Self::Black => Color::Black,
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TrainingPosition {
    /// Full starting FEN, followed by the legal main line up to the displayed board.
    pub start: String,
    pub moves: Vec<String>,
    /// Independently observed piece placement. Reject a stale history or partial animation.
    pub placement: String,
    pub bottom: Bottom,
    pub rating: u16,
    pub opponent: u16,
}
impl TrainingPosition {
    pub fn replay(&self) -> Result<Game> {
        ensure!(
            (400..=3000).contains(&self.rating) && (400..=3000).contains(&self.opponent),
            "rating"
        );
        ensure!(
            self.moves.len() <= 512 && self.placement.len() <= 71,
            "size"
        );
        let mut game = Game {
            pos: parse(&self.start)?,
            ..Game::default()
        };
        for uci in &self.moves {
            ensure!((4..=5).contains(&uci.len()), "move length");
            game.play(uci)?;
        }
        ensure!(
            fen(&game.pos).split_whitespace().next() == Some(&self.placement),
            "board mismatch"
        );
        Ok(game)
    }
}

#[derive(Serialize, ToSchema)]
pub struct Choice {
    pub san: String,
    pub uci: String,
    /// Probability over every legal move, not normalized over the three displayed lines.
    pub probability: f32,
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    pub bound: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct PlayedMove {
    pub san: String,
    pub probability: f32,
}

#[derive(Serialize, ToSchema)]
pub struct TrainingAdvice {
    pub fen: String,
    pub your_turn: bool,
    pub terminal: Option<String>,
    pub result: String,
    /// Positive values favor the player at the bottom, regardless of board orientation.
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    pub bound: Option<String>,
    /// Stockfish win, draw and loss per thousand, from the bottom player's perspective.
    pub wdl: Option<[u32; 3]>,
    pub depth: Option<u32>,
    pub choices: Vec<Choice>,
    pub last_played: Option<PlayedMove>,
    pub model: String,
    pub version: i32,
}
fn perspective(wdl: [u32; 3], ours: bool) -> [u32; 3] {
    if ours { wdl } else { [wdl[2], wdl[1], wdl[0]] }
}

impl Runtime {
    pub async fn advise(&self, g: &Game, input: &TrainingPosition) -> Result<TrainingAdvice> {
        let bottom = input.bottom.color();
        let ours = g.pos.turn() == bottom;
        let mut out = TrainingAdvice {
            fen: fen(&g.pos),
            your_turn: ours,
            terminal: g.end().map(str::to_owned),
            result: g.score().to_owned(),
            cp: None,
            mate: None,
            bound: None,
            wdl: None,
            depth: None,
            choices: Vec::new(),
            last_played: None,
            model: self.config.model.clone(),
            version: self.version,
        };
        let deadline = Instant::now() + Duration::from_millis(self.config.budget_ms);
        let last = async {
            let i = g.history.iter().rposition(|pos| pos.turn() == bottom)?;
            let played = g.moves.get(i)?;
            let prior = Game {
                pos: g.history.get(i)?.clone(),
                ..Game::default()
            };
            let policy = self
                .infer(&prior, input.rating, input.opponent, deadline)
                .await
                .ok()?;
            let probability = policy.iter().find(|(m, _)| m == &played.uci)?.1;
            Some(PlayedMove {
                san: played.san.clone(),
                probability,
            })
        };
        if out.terminal.is_some() {
            out.last_played = timeout_at(deadline, last).await.ok().flatten();
            return Ok(out);
        }
        let current = async {
            if ours {
                self.infer(g, input.rating, input.opponent, deadline)
                    .await
                    .map(Some)
            } else {
                Ok(None)
            }
        };
        let (search, policy, previous) = tokio::join!(
            self.pool
                .search(g, deadline, if ours { 3 } else { 1 }, None, None),
            timeout_at(deadline, current),
            timeout_at(deadline, last)
        );
        let search = search?;
        let policy = policy??;
        out.last_played = previous.ok().flatten();
        let best = search
            .lines
            .iter()
            .find(|l| l.mv == search.best)
            .context("missing evaluation")?;
        legal(&g.pos, &best.mv)?;
        let sign = if ours { 1 } else { -1 };
        out.cp = best.mate.is_none().then_some(best.cp * sign);
        out.mate = best.mate.map(|m| m * sign);
        out.bound = best.bound.as_ref().map(|b| match (ours, b.as_str()) {
            (false, "lowerbound") => "upperbound".to_owned(),
            (false, "upperbound") => "lowerbound".to_owned(),
            _ => b.clone(),
        });
        out.wdl = best.wdl.map(|wdl| perspective(wdl, ours));
        out.depth = Some(best.depth);
        if let Some(policy) = policy {
            for line in &search.lines {
                if out.choices.iter().any(|choice| choice.uci == line.mv) {
                    continue;
                }
                let mut next = Game {
                    pos: g.pos.clone(),
                    ..Game::default()
                };
                next.play(&line.mv)?;
                let san = next.moves.pop().context("missing SAN")?.san;
                let probability = policy
                    .iter()
                    .find(|(m, _)| m == &line.mv)
                    .context("missing policy")?
                    .1;
                out.choices.push(Choice {
                    san,
                    uci: line.mv.clone(),
                    probability,
                    cp: line.mate.is_none().then_some(line.cp),
                    mate: line.mate,
                    bound: line.bound.clone(),
                });
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replay_restores_rights_and_rejects_stale_positions() -> Result<()> {
        let mut input = TrainingPosition {
            start: fen(&Game::default().pos),
            moves: vec!["e2e4".into()],
            placement: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR".into(),
            bottom: Bottom::Black,
            rating: 1500,
            opponent: 1400,
        };
        let g = input.replay()?;
        assert!(fen(&g.pos).ends_with(" b KQkq e3 0 1"));
        assert_eq!(g.pos.turn(), input.bottom.color());
        input.moves.push("e7e5".into());
        assert!(input.replay().is_err());
        input.moves[1] = "e7e4".to_owned();
        assert!(input.replay().is_err());
        assert_eq!(perspective([15, 705, 280], false), [280, 705, 15]);
        Ok(())
    }
}
