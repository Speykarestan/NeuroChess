use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Dataset {
    pub month: String,
    pub min_rating: u16,
    pub max_rating: u16,
    pub time_control: String,
    pub sample_percent: u8,
    pub max_games: u32,
    pub split: String,
}
impl Dataset {
    pub fn valid(&self) -> bool {
        let month = self
            .month
            .split_once('-')
            .and_then(|(y, m)| Some((y.parse::<u16>().ok()?, m.parse::<u8>().ok()?)));
        self.month.len() == 7
            && self.month.bytes().all(|c| c.is_ascii_digit() || c == b'-')
            && month.is_some_and(|(y, m)| (2013..=2100).contains(&y) && (1..=12).contains(&m))
            && self.min_rating <= self.max_rating
            && self.max_rating <= 4000
            && (1..=100).contains(&self.sample_percent)
            && (1..=100000).contains(&self.max_games)
            && matches!(self.split.as_str(), "training" | "holdout")
            && matches!(
                self.time_control.as_str(),
                "any" | "bullet" | "blitz" | "rapid" | "classical"
            )
    }
}
pub fn speed(value: &str) -> Option<&'static str> {
    let (base, inc) = value.split_once('+')?;
    let seconds = base
        .parse::<u32>()
        .ok()?
        .checked_add(inc.parse::<u32>().ok()?.checked_mul(40)?)?;
    Some(match seconds {
        0..180 => "bullet",
        180..480 => "blitz",
        480..1500 => "rapid",
        _ => "classical",
    })
}
pub const BASE: &str = "https://database.lichess.org/standard";
pub fn checksums(data: &str) -> Vec<(String, String)> {
    data.lines()
        .filter_map(|s| {
            let mut fields = s.split_whitespace();
            let digest = fields.next()?;
            let month = fields
                .next()?
                .strip_prefix("lichess_db_standard_rated_")?
                .strip_suffix(".pgn.zst")?;
            (month.len() == 7
                && digest.len() == 64
                && digest.bytes().all(|c| c.is_ascii_hexdigit()))
            .then(|| (month.to_string(), digest.to_string()))
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn integrity() {
        assert_eq!(speed("180+2"), Some("blitz"));
        assert_eq!(speed("600+0"), Some("rapid"));
        assert!(checksums("bad  lichess_db_standard_rated_2013-01.pgn.zst").is_empty());
    }
}
