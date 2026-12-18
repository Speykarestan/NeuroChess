use super::*;
use chess_core::{
    Game, Position,
    behavior::{Profile, Style},
    completed,
    evaluation::{VERSION, estimate},
};
use engine_orchestrator::coach::{TrainingAdvice, TrainingPosition};
use engine_orchestrator::{Player, study};
use std::collections::BTreeMap;

#[utoipa::path(post,path="/api/v1/training/position",request_body=TrainingPosition,
 responses((status=200,body=TrainingAdvice),(status=401),(status=403),(status=422),(status=429),(status=503),(status=504)))]
pub async fn coach(
    State(s): State<App>,
    Json(input): Json<TrainingPosition>,
) -> Reply<TrainingAdvice> {
    let game = input.replay().map_err(|_| BAD)?;
    let rt = s.runtime().await;
    let advice = rt.advise(&game, &input).await.map_err(|error| {
        match error.downcast_ref::<stockfish_pool::Failure>() {
            Some(stockfish_pool::Failure::Busy) => BUSY,
            Some(stockfish_pool::Failure::Timeout) => {
                Fault(StatusCode::GATEWAY_TIMEOUT, "deadline")
            }
            _ => DOWN,
        }
    })?;
    Ok(Json(advice))
}

async fn record(s: &App, kind: &str, role: Role, mut body: Value) -> Reply {
    let id = Uuid::new_v4();
    body["id"] = json!(id);
    persistence::report(&s.db, kind, role.name(), id, &body).await?;
    Ok(Json(body))
}
#[utoipa::path(get,path="/api/v1/reports/{kind}",params(("kind"=String,Path),Page),responses((status=200,body=[Object])))]
pub async fn reports(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Path(kind): Path<String>,
    Query(page): Query<Page>,
) -> Reply<Vec<Value>> {
    if !matches!(kind.as_str(), "benchmark" | "calibration" | "analysis") {
        return Err(BAD);
    }
    let (limit, offset) = page.values();
    Ok(Json(sqlx::query_scalar("SELECT body||jsonb_build_object('date',created_at) FROM reports WHERE owner=$1 AND kind=$2 ORDER BY created_at DESC LIMIT $3 OFFSET $4").bind(role.name()).bind(kind).bind(limit).bind(offset).fetch_all(&s.db).await?))
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Import {
    pgn: String,
}
#[utoipa::path(post,path="/api/v1/analysis",request_body=Import,responses((status=200,body=Object),(status=422)))]
pub async fn analysis(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Json(input): Json<Import>,
) -> Reply {
    let _permit = s.heavy.try_acquire().map_err(|_| BUSY)?;
    let g = completed(&input.pgn).map_err(|_| BAD)?;
    if g.moves.len() > 512 {
        return Err(BAD);
    }
    let rt = s.runtime().await;
    let rows = study::analyze(&rt.pool, &g, 3000).await.map_err(|_| DOWN)?;
    let mut counts = BTreeMap::<String, u32>::new();
    for row in &rows {
        *counts.entry(row.quality.label.clone()).or_default() += 1
    }
    let acpl = rows
        .iter()
        .map(|r| f64::from(r.quality.loss_cp))
        .sum::<f64>()
        / rows.len() as f64;
    let accuracy = rows.iter().map(|r| r.quality.accuracy).sum::<f64>() / rows.len() as f64;
    record(&s,"analysis",role,json!({"version":VERSION,"engine":stockfish_pool::ENGINE,"opening":g.opening(),"pgn":g.pgn(&g.result),"rows":rows,"counts":counts,"acpl":acpl,"accuracy":accuracy})).await
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Trials {
    samples: u32,
}
fn neutral() -> Profile {
    Profile {
        min_rating: 400,
        max_rating: 3000,
        style: Style::Balanced,
        preferred_eco: String::new(),
        dataset: None,
        target_acpl: 35.,
    }
}
#[utoipa::path(post,path="/api/v1/benchmarks",request_body=Trials,responses((status=200,body=Object)))]
pub async fn benchmark(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Json(trials): Json<Trials>,
) -> Reply {
    if !(3..=100).contains(&trials.samples) {
        return Err(BAD);
    }
    let _permit = s.heavy.try_acquire().map_err(|_| BUSY)?;
    let rt = s.runtime().await;
    let mut game = Game::default();
    let mut samples = Vec::new();
    let mut timeouts = 0;
    let mut fallbacks = 0;
    let profile = neutral();
    for i in 0..trials.samples {
        if game.end().is_some() {
            game = Game::default()
        }
        let d = rt
            .decide(
                &game,
                Player {
                    rating: 1500,
                    opponent: 1500,
                    remaining: 300000,
                    increment: 0,
                    seed: 42 + u64::from(i),
                    profile: &profile,
                    empirical_acpl: None,
                },
                None,
            )
            .await
            .map_err(|_| DOWN)?;
        samples.push(d.elapsed_ms);
        timeouts += u32::from(d.timeout);
        fallbacks += u32::from(d.fallback);
        game.play(&d.uci).map_err(|_| DOWN)?;
    }
    let [p50, p95, p99] = metrics::percentiles(samples.clone());
    record(&s,"benchmark",role,json!({"config":rt.config,"model_sha":rt.model.sha,"engine":stockfish_pool::ENGINE,"samples":samples,"concurrency":1,"p50":p50,"p95":p95,"p99":p99,"timeouts":timeouts,"fallbacks":fallbacks,"scope":"warm decision, milliseconds"})).await
}
#[derive(Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Tournament {
    rating: u16,
    opponent: u16,
    games: u32,
    seed: u64,
    holdout: Uuid,
    profile: Profile,
}
#[utoipa::path(post,path="/api/v1/calibration",request_body=Tournament,responses((status=200,body=Object),(status=422)))]
pub async fn calibrate(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Json(t): Json<Tournament>,
) -> Reply {
    if !t.profile.valid()
        || !(t.profile.min_rating..=t.profile.max_rating).contains(&t.rating)
        || !(400..=3000).contains(&t.opponent)
        || !(1..=12).contains(&t.games)
    {
        return Err(BAD);
    }
    let _permit = s.heavy.try_acquire().map_err(|_| BUSY)?;
    let reference:Value=sqlx::query_scalar("SELECT summary FROM jobs WHERE id=$1 AND state='complete' AND config->>'split'='holdout' AND games>0").bind(t.holdout).fetch_optional(&s.db).await?.ok_or(BAD)?;
    let training = games::empirical(&s, &t.profile).await?;
    let rt = s.runtime().await;
    if rt.config.threads != 1 {
        return Err(Fault(
            StatusCode::UNPROCESSABLE_ENTITY,
            "single_thread_required",
        ));
    }
    let mut human = BTreeMap::<String, u64>::new();
    for row in reference["groups"].as_array().ok_or(BAD)? {
        if row["band"] == u64::from(t.rating / 200 * 200) && row["speed"] == "blitz" {
            *human
                .entry(row["label"].as_str().ok_or(BAD)?.into())
                .or_default() += row["n"].as_u64().ok_or(BAD)?;
        }
    }
    if human.is_empty() {
        return Err(Fault(
            StatusCode::UNPROCESSABLE_ENTITY,
            "missing_holdout_band",
        ));
    }
    let mut simulated = BTreeMap::<String, u64>::new();
    let mut results = [0u32; 3];
    let mut games = Vec::new();
    let baseline = neutral();
    for i in 0..t.games {
        let mut g = Game::default();
        let white = i % 2 == 0;
        while g.end().is_none() && !g.claim() && g.moves.len() < 400 {
            let own = g.pos.turn().is_white() == white;
            let (rating, opponent, profile) = if own {
                (t.rating, t.opponent, &t.profile)
            } else {
                (t.opponent, t.rating, &baseline)
            };
            let empirical_acpl = if own {
                training.as_ref().and_then(|v| {
                    games::acpl(v, rating, chess_core::phase(&g.pos, g.moves.len()), "blitz")
                })
            } else {
                None
            };
            let d = rt
                .decide(
                    &g,
                    Player {
                        rating,
                        opponent,
                        remaining: 300000,
                        increment: 0,
                        seed: t.seed.wrapping_add(u64::from(i) * 4096),
                        profile,
                        empirical_acpl,
                    },
                    Some(1500),
                )
                .await
                .map_err(|_| DOWN)?;
            if own {
                let row = study::evaluate(&rt.pool, &g, &d.uci, 1500)
                    .await
                    .map_err(|_| DOWN)?;
                *simulated.entry(row.quality.label).or_default() += 1;
            }
            g.play(&d.uci).map_err(|_| DOWN)?;
        }
        let score = if g.claim() { "1/2-1/2" } else { g.score() };
        if score == "*" {
            return Err(Fault(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unfinished_tournament_game",
            ));
        }
        let idx = if score == "1/2-1/2" {
            1
        } else if (score == "1-0") == white {
            0
        } else {
            2
        };
        results[idx] += 1;
        games.push(g.pgn(score));
    }
    let [wins, draws, losses] = results;
    let (rating, interval) = estimate(t.opponent, wins, draws, losses).ok_or(BAD)?;
    let expected = 1. / (1. + 10f64.powf((f64::from(t.opponent) - f64::from(t.rating)) / 400.));
    let observed = (f64::from(wins) + 0.5 * f64::from(draws)) / f64::from(t.games);
    record(&s,"calibration",role,json!({"version":"simulation-1","classifier":VERSION,"model_sha":rt.model.sha,"engine":stockfish_pool::ENGINE,"config":t,"wins":wins,"draws":draws,"losses":losses,"expected":expected,"observed":observed,"estimate":rating,"interval":interval,"human":human,"simulated":simulated,"games":games})).await
}
