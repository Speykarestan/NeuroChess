use crate::{Chess, Position, book, legal, phase};
use rand::{Rng, SeedableRng, rngs::StdRng};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema, PartialEq, Default)]
pub enum Style {
    #[default]
    Balanced,
    Sharp,
    Quiet,
}
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub min_rating: u16,
    pub max_rating: u16,
    pub style: Style,
    pub preferred_eco: String,
    pub target_acpl: f64,
    pub dataset: Option<String>,
}
impl Profile {
    pub fn valid(&self) -> bool {
        (400..=3000).contains(&self.min_rating)
            && (self.min_rating..=3000).contains(&self.max_rating)
            && (0.0..=1000.).contains(&self.target_acpl)
            && self.preferred_eco.len() <= 3
            && self
                .preferred_eco
                .chars()
                .all(|c| c.is_ascii_alphanumeric())
    }
}
pub fn budget(max_ms: u64, clock_ms: u64, inc_ms: u64, adaptive: bool) -> u64 {
    let safe = clock_ms.saturating_sub(30);
    let target = if adaptive {
        clock_ms / 28 + inc_ms * 3 / 4
    } else {
        max_ms
    };
    max_ms.min(safe).min(target.max(25))
}
pub struct Context<'a> {
    pub pos: &'a Chess,
    pub ply: usize,
    pub seed: u64,
    pub profile: &'a Profile,
    pub remaining_ms: u64,
    pub empirical_acpl: Option<f64>,
}
impl Context<'_> {
    // Sample the masked Maia policy once, conditioned on measured candidate losses.
    pub fn sample(&self, policy: &[(String, f32)], losses: &[(String, i32)]) -> Option<String> {
        let target = self.empirical_acpl.unwrap_or(self.profile.target_acpl);
        let complexity = (policy.len() as f64 / 35.).clamp(0.5, 1.5);
        let temp = (0.80
            + target / 220.
            + 0.08 * complexity
            + if self.remaining_ms < 15000 { 0.12 } else { 0. }
            - if phase(self.pos, self.ply) == "endgame" {
                0.06
            } else {
                0.
            })
        .clamp(0.6, 1.55);
        let mut weights = Vec::new();
        for (mv, prob) in policy {
            let m = legal(self.pos, mv).ok()?;
            let mut after = self.pos.clone();
            after.play_unchecked(m);
            let tactical = m.is_capture() || after.is_check();
            let style = match (&self.profile.style, tactical) {
                (Style::Sharp, true) => 1.6,
                (Style::Quiet, true) => 0.62,
                _ => 1.,
            };
            let preference = if !self.profile.preferred_eco.is_empty()
                && book(&after).is_some_and(|o| o.eco.starts_with(&self.profile.preferred_eco))
            {
                2.3
            } else {
                1.
            };
            let evidence = losses
                .iter()
                .find(|(u, _)| u == mv)
                .map_or(1., |(_, loss)| {
                    (-f64::from(*loss) / (100. + target * 4.)).exp()
                });
            let weight = f64::from(*prob).powf(1. / temp) * style * preference * evidence;
            weights.push((mv, weight));
        }
        let mut rng = StdRng::seed_from_u64(self.seed.wrapping_add(self.ply as u64));
        let mut choice = rng.random::<f64>() * weights.iter().map(|(_, w)| w).sum::<f64>();
        for (mv, w) in weights {
            choice -= w;
            if choice < 0. {
                return Some(mv.clone());
            }
        }
        None
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clock() {
        assert_eq!(budget(500, 20, 0, true), 0);
        assert_eq!(budget(500, 2800, 0, true), 100);
        assert_eq!(budget(500, 1000, 1000, true), 500);
    }
}
