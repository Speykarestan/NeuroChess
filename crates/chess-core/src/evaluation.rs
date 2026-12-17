use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
pub const VERSION: &str = "nc-1";
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct Quality {
    pub label: String,
    pub loss_cp: i32,
    pub win_loss: f64,
    pub accuracy: f64,
    pub book: bool,
}
pub fn probability(cp: i32) -> f64 {
    1.0 / (1.0 + (-f64::from(cp) / 270.).exp())
}
pub fn classify(
    best: i32,
    played: i32,
    gap: i32,
    is_best: bool,
    sacrifice: bool,
    book: bool,
) -> Quality {
    let loss = if is_best { 0 } else { (best - played).max(0) };
    let delta = if is_best {
        0.
    } else {
        (probability(best) - probability(played)).max(0.)
    };
    let label = if is_best && gap >= 120 && sacrifice && best >= -30 {
        "Brilliant"
    } else if is_best && gap >= 100 && best.abs() <= 400 {
        "Great"
    } else if delta >= 0.2
        || (best >= 29000 && played < 29000 && !is_best)
        || (played <= -29000 && best > -29000)
    {
        "Blunder"
    } else if delta >= 0.10 || (loss >= 200 && best.abs() < 600) {
        "Mistake"
    } else if delta >= 0.045 || (loss >= 90 && best.abs() < 600) {
        "Inaccuracy"
    } else if book {
        "Book"
    } else if is_best || loss == 0 {
        "Best"
    } else if loss <= 18 || delta < 0.01 {
        "Excellent"
    } else {
        "Good"
    };
    Quality {
        label: label.into(),
        loss_cp: loss.min(1000),
        win_loss: delta,
        accuracy: 100. * (-4. * delta).exp(),
        book,
    }
}
pub fn interval(positive: f64, n: u64) -> Option<[f64; 2]> {
    if n == 0 {
        return None;
    }
    let n = n as f64;
    let p = positive / n;
    let z = 1.96_f64;
    let m = p + z * z / (2. * n);
    let h = z * ((p * (1. - p) + z * z / (4. * n)) / n).sqrt();
    Some([
        ((m - h) / (1. + z * z / n)).max(0.),
        ((m + h) / (1. + z * z / n)).min(1.),
    ])
}
pub fn estimate(opponent: u16, wins: u32, draws: u32, losses: u32) -> Option<(f64, [f64; 2])> {
    let n = u64::from(wins + draws + losses);
    let score = f64::from(wins) + 0.5 * f64::from(draws);
    let [lo, hi] = interval(score, n)?;
    let elo = |p: f64| {
        let p = p.clamp(0.001, 0.999);
        f64::from(opponent) + 400. * (p / (1. - p)).log10()
    };
    Some((elo((score + 0.5) / (n + 1) as f64), [elo(lo), elo(hi)]))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classes() {
        assert_eq!(classify(10, -500, 0, false, false, true).label, "Blunder");
        assert_eq!(classify(50, 50, 200, true, true, false).label, "Brilliant");
        assert_eq!(
            classify(30000, 500, 40, false, false, false).label,
            "Blunder"
        );
        assert_eq!(estimate(1450, 2, 4, 2).map(|p| p.0), Some(1450.));
        assert_eq!(interval(0., 0), None);
    }
}
