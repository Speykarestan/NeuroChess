pub mod behavior;
pub mod evaluation;
pub use pgn_reader::Reader;
use pgn_reader::{Outcome, RawTag, Visitor};
use serde::{Deserialize, Serialize};
use shakmaty::{CastlingMode, fen::Fen, san::SanPlus, uci::UciMove};
pub use shakmaty::{CastlingSide, Chess, Color, EnPassantMode, Move, Position, Role, Square};
use std::{collections::HashMap, ops::ControlFlow, sync::LazyLock};
use utoipa::ToSchema;

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum Invalid {
    #[error("invalid standard position")]
    Position,
    #[error("illegal move")]
    Move,
    #[error("game has ended")]
    End,
    #[error("invalid or oversized game")]
    Record,
}
pub fn parse(fen: &str) -> Result<Chess, Invalid> {
    if fen.len() > 128
        || !fen.is_ascii()
        || fen.split(' ').count() != 6
        || fen.contains(['\n', '\r', '~', '[', '_'])
    {
        return Err(Invalid::Position);
    }
    let pos: Chess = fen
        .parse::<Fen>()
        .map_err(|_| Invalid::Position)?
        .into_position(CastlingMode::Standard)
        .map_err(|_| Invalid::Position)?;
    if pos.fullmoves().get() > 10000 || pos.halfmoves() > 150 {
        return Err(Invalid::Position);
    }
    Ok(pos)
}
pub fn fen(p: &Chess) -> String {
    Fen::from_position(p, EnPassantMode::Always).to_string()
}
pub fn uci(m: Move) -> String {
    UciMove::from_move(m, CastlingMode::Standard).to_string()
}
pub fn legal(p: &Chess, s: &str) -> Result<Move, Invalid> {
    let m = s
        .parse::<UciMove>()
        .map_err(|_| Invalid::Move)?
        .to_move(p)
        .map_err(|_| Invalid::Move)?;
    if uci(m) != s {
        return Err(Invalid::Move);
    }
    Ok(m)
}
pub fn phase(p: &Chess, ply: usize) -> &'static str {
    if p.board().occupied().count() <= 12 {
        "endgame"
    } else if ply < 18 {
        "opening"
    } else {
        "middlegame"
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct Ply {
    pub uci: String,
    pub san: String,
}
#[derive(Clone, Debug, Default)]
pub struct Game {
    pub pos: Chess,
    pub moves: Vec<Ply>,
    pub history: Vec<Chess>,
    pub tags: HashMap<String, String>,
    pub result: String,
}
impl Game {
    pub fn from_moves(moves: &[Ply]) -> Result<Self, Invalid> {
        let mut g = Self::default();
        for m in moves {
            g.play(&m.uci)?
        }
        Ok(g)
    }
    pub fn play(&mut self, s: &str) -> Result<(), Invalid> {
        let m = legal(&self.pos, s)?;
        self.apply(m)
    }
    fn apply(&mut self, m: Move) -> Result<(), Invalid> {
        if self.end().is_some() {
            return Err(Invalid::End);
        }
        if self.moves.len() >= 1024 {
            return Err(Invalid::Record);
        }
        self.history.push(self.pos.clone());
        let san = SanPlus::from_move_and_play_unchecked(&mut self.pos, m).to_string();
        self.moves.push(Ply { uci: uci(m), san });
        Ok(())
    }
    fn repetitions(&self) -> usize {
        1 + self
            .history
            .iter()
            .rev()
            .take(self.pos.halfmoves() as usize)
            .filter(|p| **p == self.pos)
            .count()
    }
    pub fn claim(&self) -> bool {
        self.pos.halfmoves() >= 100 || self.repetitions() >= 3
    }
    pub fn end(&self) -> Option<&'static str> {
        if self.pos.is_checkmate() {
            Some("checkmate")
        } else if self.pos.is_stalemate() {
            Some("stalemate")
        } else if self.pos.is_insufficient_material() {
            Some("insufficient material")
        } else if self.pos.halfmoves() >= 150 {
            Some("75 moves")
        } else if self.repetitions() >= 5 {
            Some("fivefold repetition")
        } else {
            None
        }
    }
    pub fn score(&self) -> &'static str {
        match self.end() {
            Some("checkmate") => {
                if self.pos.turn() == Color::Black {
                    "1-0"
                } else {
                    "0-1"
                }
            }
            Some(_) => "1/2-1/2",
            None => "*",
        }
    }
    pub fn pgn(&self, result: &str) -> String {
        let start = self.history.first().unwrap_or(&self.pos);
        let mut out = format!(
            "[Event \"NeuroChess training\"]\n[Site \"Local\"]\n[Date \"????.??.??\"]\n[Round \"-\"]\n[White \"White\"]\n[Black \"Black\"]\n[Result \"{result}\"]\n"
        );
        if fen(start) != fen(&Chess::default()) {
            out.push_str(&format!("[SetUp \"1\"]\n[FEN \"{}\"]\n", fen(start)))
        }
        out.push('\n');
        for (i, (m, p)) in self.moves.iter().zip(&self.history).enumerate() {
            if p.turn() == Color::White {
                out.push_str(&format!("{}. ", p.fullmoves()))
            } else if i == 0 {
                out.push_str(&format!("{}... ", p.fullmoves()))
            }
            out.push_str(&m.san);
            out.push(' ');
        }
        out.push_str(result);
        out
    }
    pub fn opening(&self) -> Option<&'static Opening> {
        std::iter::once(&self.pos)
            .chain(self.history.iter().rev())
            .find_map(|p| book(p))
    }
}

pub struct Mainline;
impl Visitor for Mainline {
    type Tags = HashMap<String, String>;
    type Movetext = Game;
    type Output = Result<Game, Invalid>;
    fn begin_tags(&mut self) -> ControlFlow<Self::Output, Self::Tags> {
        ControlFlow::Continue(HashMap::new())
    }
    fn tag(
        &mut self,
        tags: &mut Self::Tags,
        name: &[u8],
        value: RawTag<'_>,
    ) -> ControlFlow<Self::Output> {
        if name.len() > 64 || value.as_bytes().len() > 1024 || tags.len() >= 64 {
            return ControlFlow::Break(Err(Invalid::Record));
        }
        let Ok(v) = std::str::from_utf8(value.as_bytes()) else {
            return ControlFlow::Break(Err(Invalid::Record));
        };
        tags.insert(String::from_utf8_lossy(name).into_owned(), v.to_owned());
        ControlFlow::Continue(())
    }
    fn begin_movetext(&mut self, tags: Self::Tags) -> ControlFlow<Self::Output, Game> {
        let pos = match tags.get("FEN").map(|f| parse(f)).transpose() {
            Ok(p) => p.unwrap_or_default(),
            Err(e) => return ControlFlow::Break(Err(e)),
        };
        ControlFlow::Continue(Game {
            tags,
            pos,
            ..Game::default()
        })
    }
    fn san(&mut self, g: &mut Game, s: SanPlus) -> ControlFlow<Self::Output> {
        match s
            .san
            .to_move(&g.pos)
            .map_err(|_| Invalid::Move)
            .and_then(|m| g.apply(m))
        {
            Ok(_) => ControlFlow::Continue(()),
            Err(e) => ControlFlow::Break(Err(e)),
        }
    }
    fn outcome(&mut self, g: &mut Game, o: Outcome) -> ControlFlow<Self::Output> {
        g.result = o.to_string();
        ControlFlow::Continue(())
    }
    fn end_game(&mut self, g: Game) -> Self::Output {
        if g.moves.is_empty()
            || g.tags.get("Result").is_some_and(|r| r != &g.result)
            || (g.score() != "*" && g.score() != g.result)
        {
            return Err(Invalid::Record);
        }
        Ok(g)
    }
}
pub fn completed(pgn: &str) -> Result<Game, Invalid> {
    if pgn.len() > 128 * 1024 {
        return Err(Invalid::Record);
    }
    let mut reader = Reader::new(pgn.as_bytes());
    let g = reader
        .read_game(&mut Mainline)
        .map_err(|_| Invalid::Record)?
        .ok_or(Invalid::Record)??;
    if !matches!(g.result.as_str(), "1-0" | "0-1" | "1/2-1/2")
        || reader
            .read_game(&mut Mainline)
            .map_err(|_| Invalid::Record)?
            .is_some()
    {
        return Err(Invalid::Record);
    }
    Ok(g)
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Opening {
    pub eco: &'static str,
    pub name: &'static str,
    pub line: &'static str,
}
pub static OPENINGS: LazyLock<HashMap<Chess, Opening>> = LazyLock::new(|| {
    let mut map = HashMap::new();
    for data in [
        include_str!("../openings/a.tsv"),
        include_str!("../openings/b.tsv"),
        include_str!("../openings/c.tsv"),
        include_str!("../openings/d.tsv"),
        include_str!("../openings/e.tsv"),
    ] {
        'line: for row in data.lines().skip(1) {
            let mut cols = row.split('\t');
            if let (Some(eco), Some(name), Some(line)) = (cols.next(), cols.next(), cols.next()) {
                let mut p = Chess::default();
                for tok in line.split_whitespace().filter(|s| !s.ends_with('.')) {
                    let Some(m) = tok
                        .parse::<SanPlus>()
                        .ok()
                        .and_then(|s| s.san.to_move(&p).ok())
                    else {
                        continue 'line;
                    };
                    p.play_unchecked(m);
                }
                map.insert(p, Opening { eco, name, line });
            }
        }
    }
    map
});
pub fn book(p: &Chess) -> Option<&'static Opening> {
    OPENINGS.get(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rules() -> Result<(), Invalid> {
        assert_eq!(shakmaty::perft(&Chess::default(), 4), 197281);
        assert!(parse("8/8/8/8/8/8/8/8 w - - 0 1").is_err());
        let mut g = Game::default();
        assert!(g.play("e2e5").is_err());
        for m in ["f2f3", "e7e5", "g2g4", "d8h4"] {
            g.play(m)?
        }
        assert_eq!(g.score(), "0-1");
        assert_eq!(completed(&g.pgn("0-1"))?.pos, g.pos);
        assert!(completed("1. e5 1-0").is_err());
        assert!(completed("1. e4 *").is_err());
        assert!(OPENINGS.len() > 3000);
        Ok(())
    }
    #[test]
    fn special() -> Result<(), Invalid> {
        for (f, m) in [
            ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"),
            ("7k/8/8/3pP3/8/8/8/K7 w - d6 0 1", "e5d6"),
            ("7k/P7/8/8/8/8/8/K7 w - - 0 1", "a7a8n"),
        ] {
            legal(&parse(f)?, m)?;
        }
        let mut g = Game::default();
        for i in 1..=4 {
            for m in ["g1f3", "g8f6", "f3g1", "f6g8"] {
                g.play(m)?
            }
            assert_eq!(g.claim(), i >= 2)
        }
        assert_eq!(g.end(), Some("fivefold repetition"));
        g.pos = parse("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")?;
        assert_eq!(g.end(), Some("stalemate"));
        g.pos = parse("7k/8/8/8/8/8/1R6/K7 w - - 149 80")?;
        assert!(g.claim());
        g.play("b2c2")?;
        assert_eq!(g.end(), Some("75 moves"));
        Ok(())
    }
}
