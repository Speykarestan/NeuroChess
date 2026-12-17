use chess_core::{CastlingSide, Chess, Color, EnPassantMode, Position, parse, uci};
use ort::{session::Session, value::Tensor};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{Arc, Mutex},
};
use tokio::{
    sync::Semaphore,
    time::{Instant, timeout_at},
};
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid Maia manifest or policy parity failure")]
    Invalid,
    #[error("Maia capacity exhausted")]
    Busy,
    #[error("ONNX error")]
    Runtime(#[from] ort::Error),
    #[error("model artifact unavailable")]
    Io(#[from] std::io::Error),
}
type Result<T> = std::result::Result<T, Error>;
pub type Policy = Vec<(String, f32)>;
#[derive(Deserialize)]
struct Case {
    fen: String,
    player: u16,
    opponent: u16,
    probs: HashMap<String, f32>,
}
#[derive(Deserialize)]
struct Manifest {
    kind: String,
    version: String,
    source: String,
    sha256: String,
    moves: Vec<String>,
    cases: Vec<Case>,
}
fn bucket(elo: u16) -> i64 {
    i64::from(elo.saturating_sub(1000) / 100).min(10)
}
fn encode(p: &Chess) -> Vec<f32> {
    let mut board = p.to_setup(EnPassantMode::Always);
    if board.turn == Color::Black {
        board.mirror()
    }
    let mut tensor = vec![0.; 18 * 64];
    for (square, piece) in board.board.iter() {
        let plane = piece.role as usize - 1 + if piece.color == Color::White { 0 } else { 6 };
        tensor[plane * 64 + square as usize] = 1.;
    }
    tensor[12 * 64..13 * 64].fill(1.);
    for (i, color) in [p.turn(), !p.turn()].iter().enumerate() {
        for (j, side) in [CastlingSide::KingSide, CastlingSide::QueenSide]
            .iter()
            .enumerate()
        {
            if p.castles().has(*color, *side) {
                let k = (13 + i * 2 + j) * 64;
                tensor[k..k + 64].fill(1.)
            }
        }
    }
    if let Some(ep) = board.ep_square {
        tensor[17 * 64 + ep as usize] = 1.
    }
    tensor
}
fn orient(m: &str, black: bool) -> String {
    m.chars()
        .map(|c| {
            if black && ('1'..='8').contains(&c) {
                char::from(b'1' + b'8' - c as u8)
            } else {
                c
            }
        })
        .collect()
}
struct Net {
    session: Session,
    moves: HashMap<String, usize>,
}
impl Net {
    fn run(&mut self, p: &Chess, a: u16, b: u16) -> Result<Policy> {
        let board = Tensor::from_array(([1usize, 18, 8, 8], encode(p)))?;
        let player = Tensor::from_array(([1usize], vec![bucket(a)]))?;
        let opponent = Tensor::from_array(([1usize], vec![bucket(b)]))?;
        let outputs = self.session.run(ort::inputs![board, player, opponent])?;
        let (shape, logits) = outputs["policy"].try_extract_tensor::<f32>()?;
        if **shape != [1, self.moves.len() as i64] || logits.iter().any(|x| !x.is_finite()) {
            return Err(Error::Invalid);
        }
        let mut legal = Vec::new();
        for m in p.legal_moves() {
            let s = uci(m);
            let idx = self
                .moves
                .get(&orient(&s, p.turn() == Color::Black))
                .ok_or(Error::Invalid)?;
            legal.push((s, logits[*idx]));
        }
        if legal.is_empty() {
            return Err(Error::Invalid);
        }
        legal.sort_by(|a, b| b.1.total_cmp(&a.1));
        let max = legal[0].1;
        let sum = legal.iter().map(|(_, x)| (x - max).exp()).sum::<f32>();
        for (_, x) in &mut legal {
            *x = (*x - max).exp() / sum
        }
        Ok(legal)
    }
}
#[derive(Clone)]
pub struct Maia {
    net: Arc<Mutex<Net>>,
    slots: Arc<Semaphore>,
    pub sha: String,
    pub max_error: f32,
}
impl Maia {
    pub fn load(root: &Path, kind: &str) -> Result<Self> {
        let source = match kind {
            "rapid" => "65aae8465eed5e65df66a24ea7370715579f9e5435098d06fe18bdb1e267e997",
            "blitz" => "5090d5d0d49dc29787c08d13febbed5b2da81a18c2ddcd8a90070cd3b43c44b2",
            _ => return Err(Error::Invalid),
        };
        let data: Manifest = serde_json::from_slice(&fs::read(root.join(format!("{kind}.json")))?)
            .map_err(|_| Error::Invalid)?;
        let bytes = fs::read(root.join(format!("{kind}.onnx")))?;
        if data.kind != kind
            || data.version != "0.11.0-v1"
            || data.source != source
            || format!("{:x}", Sha256::digest(&bytes)) != data.sha256
            || data.cases.len() < 5
        {
            return Err(Error::Invalid);
        }
        let session = Session::builder()?
            .with_intra_threads(1)?
            .with_inter_threads(1)?
            .commit_from_memory(&bytes)?;
        if session.inputs().len() != 3
            || session.outputs().first().map(|o| o.name()) != Some("policy")
        {
            return Err(Error::Invalid);
        }
        let mut net = Net {
            session,
            moves: data
                .moves
                .into_iter()
                .enumerate()
                .map(|(i, m)| (m, i))
                .collect(),
        };
        let mut max_error = 0_f32;
        for case in data.cases {
            let policy = net.run(
                &parse(&case.fen).map_err(|_| Error::Invalid)?,
                case.player,
                case.opponent,
            )?;
            if policy.len() != case.probs.len()
                || case
                    .probs
                    .iter()
                    .max_by(|a, b| a.1.total_cmp(b.1))
                    .map(|(k, _)| k)
                    != Some(&policy[0].0)
            {
                return Err(Error::Invalid);
            }
            for (m, prob) in policy {
                let delta = (prob - case.probs.get(&m).ok_or(Error::Invalid)?).abs();
                if delta > 1e-4 {
                    return Err(Error::Invalid);
                }
                max_error = max_error.max(delta);
            }
        }
        Ok(Self {
            net: Arc::new(Mutex::new(net)),
            slots: Arc::new(Semaphore::new(1)),
            sha: data.sha256,
            max_error,
        })
    }
    pub async fn predict(&self, pos: Chess, a: u16, b: u16, deadline: Instant) -> Result<Policy> {
        let permit = timeout_at(deadline, self.slots.clone().acquire_owned())
            .await
            .map_err(|_| Error::Busy)?
            .map_err(|_| Error::Busy)?;
        let net = self.net.clone();
        timeout_at(
            deadline,
            tokio::task::spawn_blocking(move || {
                let _lease = permit;
                net.lock().map_err(|_| Error::Invalid)?.run(&pos, a, b)
            }),
        )
        .await
        .map_err(|_| Error::Busy)?
        .map_err(|_| Error::Invalid)?
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mirror() {
        assert_eq!(orient("b2a1n", true), "b7a8n");
        assert_eq!([bucket(1099), bucket(1100), bucket(2100)], [0, 1, 10]);
        assert_eq!(encode(&Chess::default()).iter().sum::<f32>(), 352.);
    }
    #[test]
    #[ignore = "requires verified export and ORT_DYLIB_PATH"]
    fn parity() -> Result<()> {
        let model = Maia::load(
            Path::new(&std::env::var("MODEL_DIR").unwrap_or("/models".into())),
            "rapid",
        )?;
        println!("maximum masked probability error {}", model.max_error);
        Ok(())
    }
}
