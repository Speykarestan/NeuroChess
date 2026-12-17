use super::*;
use chess_core::{Game, Ply, Position, behavior::Profile, fen, uci};
use engine_orchestrator::{Decision, Player};

#[derive(Deserialize, Serialize, ToSchema, Clone)]
#[serde(deny_unknown_fields)]
pub struct Setup {
    pub rating: u16,
    pub opponent: u16,
    pub seconds: u64,
    pub increment: u64,
    pub seed: u64,
    pub profile: Profile,
}
impl Setup {
    pub fn valid(&self) -> bool {
        (400..=3000).contains(&self.rating)
            && (self.profile.min_rating..=self.profile.max_rating).contains(&self.opponent)
            && (30..=7200).contains(&self.seconds)
            && self.increment <= 60
            && self.profile.valid()
    }
}
#[derive(Serialize, Deserialize, ToSchema, Clone)]
pub struct Match {
    pub id: Uuid,
    pub version: i32,
    pub settings: Setup,
    pub moves: Vec<Ply>,
    pub last_search: Option<Decision>,
    pub fen: String,
    pub pgn: String,
    pub legal: Vec<String>,
    pub opening: Option<String>,
    pub in_check: bool,
    pub claim: bool,
    pub result: String,
    pub reason: Option<String>,
    pub white_ms: u64,
    pub black_ms: u64,
    pub empirical: Option<Value>,
}
fn clock(ms: u64, age: i64) -> u64 {
    ms.saturating_sub(age.max(0) as u64)
}
impl Match {
    fn finish(&mut self, score: &str, reason: &str) {
        self.result = score.into();
        self.reason = Some(reason.into());
    }
    fn refresh(&mut self, g: &Game) {
        if let Some(reason) = g.end() {
            self.finish(g.score(), reason)
        }
        self.fen = fen(&g.pos);
        self.moves = g.moves.clone();
        self.pgn = g.pgn(&self.result);
        self.opening = g.opening().map(|o| format!("{} · {}", o.eco, o.name));
        self.in_check = g.pos.is_check();
        self.claim = g.claim();
        self.legal = if self.result == "*" {
            g.pos.legal_moves().into_iter().map(uci).collect()
        } else {
            vec![]
        };
    }
}
pub async fn empirical(s: &App, profile: &Profile) -> Result<Option<Value>, Fault> {
    let Some(job) = &profile.dataset else {
        return Ok(None);
    };
    let id = job.parse::<Uuid>().map_err(|_| BAD)?;
    let summary:Value=sqlx::query_scalar("SELECT summary FROM jobs WHERE id=$1 AND state='complete' AND config->>'split'='training' AND games>0").bind(id).fetch_optional(&s.db).await?.ok_or(BAD)?;
    Ok(Some(summary))
}
pub fn acpl(summary: &Value, rating: u16, phase: &str, speed: &str) -> Option<f64> {
    let mut sum = 0.;
    let mut n = 0.;
    for row in summary["groups"].as_array()? {
        if row["band"] == u64::from(rating / 200 * 200)
            && row["phase"] == phase
            && row["speed"] == speed
        {
            let count = row["n"].as_f64()?;
            n += count;
            sum += row["acpl"].as_f64()? * count;
        }
    }
    (n > 0.).then(|| sum / n)
}
#[utoipa::path(post,path="/api/v1/games",request_body=Setup,responses((status=200,body=Match),(status=422)))]
pub async fn create(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Json(settings): Json<Setup>,
) -> Reply<Match> {
    if !settings.valid() {
        return Err(BAD);
    }
    let empirical = empirical(&s, &settings.profile).await?;
    let ms = settings.seconds * 1000;
    let mut game = Match {
        id: Uuid::new_v4(),
        version: 1,
        settings,
        moves: vec![],
        last_search: None,
        fen: String::new(),
        pgn: String::new(),
        legal: vec![],
        opening: None,
        in_check: false,
        claim: false,
        result: "*".into(),
        reason: None,
        white_ms: ms,
        black_ms: ms,
        empirical,
    };
    game.refresh(&Game::default());
    sqlx::query("INSERT INTO games(id,owner,body) VALUES($1,$2,$3)")
        .bind(game.id)
        .bind(role.name())
        .bind(sqlx::types::Json(&game))
        .execute(&s.db)
        .await?;
    Ok(Json(game))
}
async fn load(s: &App, id: Uuid, role: Role) -> Result<Match, Fault> {
    let (body,elapsed):(sqlx::types::Json<Match>,i64)=sqlx::query_as("SELECT body,(extract(epoch FROM clock_timestamp()-updated_at)*1000)::bigint FROM games WHERE id=$1 AND owner=$2").bind(id).bind(role.name()).fetch_one(&s.db).await?;
    let mut m = body.0;
    if m.result == "*" {
        m.white_ms = clock(m.white_ms, elapsed);
        if m.white_ms == 0 {
            let g = Game::from_moves(&m.moves).map_err(|_| BAD)?;
            m.finish(
                if g.pos.has_insufficient_material(chess_core::Color::Black) {
                    "1/2-1/2"
                } else {
                    "0-1"
                },
                "time",
            );
            m.refresh(&g);
            store(s, role, &mut m).await?;
        }
    }
    Ok(m)
}
async fn store(s: &App, role: Role, m: &mut Match) -> Result<(), Fault> {
    m.version += 1;
    let changes=sqlx::query("UPDATE games SET body=$1,version=version+1,updated_at=clock_timestamp() WHERE id=$2 AND version=$3 AND owner=$4")
 .bind(sqlx::types::Json(&*m)).bind(m.id).bind(m.version-1).bind(role.name()).execute(&s.db).await?;
    if changes.rows_affected() != 1 {
        return Err(CONFLICT);
    }
    Ok(())
}
#[utoipa::path(get,path="/api/v1/games/{id}",params(("id"=Uuid,Path)),responses((status=200,body=Match)))]
pub async fn get_game(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Reply<Match> {
    Ok(Json(load(&s, id, role).await?))
}
#[utoipa::path(get,path="/api/v1/games",params(Page),responses((status=200,body=[Object])))]
pub async fn recent(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Query(page): Query<Page>,
) -> Reply<Vec<Value>> {
    let (limit, offset) = page.values();
    Ok(Json(sqlx::query_scalar("SELECT jsonb_build_object('id',id,'updated_at',updated_at,'opening',body->'opening','result',body->'result','plies',jsonb_array_length(body->'moves')) FROM games WHERE owner=$1 ORDER BY updated_at DESC LIMIT $2 OFFSET $3").bind(role.name()).bind(limit).bind(offset).fetch_all(&s.db).await?))
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Action {
    version: i32,
    action: String,
    uci: Option<String>,
}
#[utoipa::path(post,path="/api/v1/games/{id}",params(("id"=Uuid,Path)),request_body=Action,responses((status=200,body=Match),(status=409),(status=422)))]
pub async fn act(
    State(s): State<App>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(input): Json<Action>,
) -> Reply<Match> {
    let mut m = load(&s, id, role).await?;
    if m.version != input.version || m.result != "*" {
        return Err(CONFLICT);
    }
    let mut g = Game::from_moves(&m.moves).map_err(|_| BAD)?;
    match input.action.as_str() {
        "resign" => m.finish("0-1", "resignation"),
        "claim" => {
            let mut intended = g.clone();
            if let Some(mv) = input.uci {
                intended.play(&mv).map_err(|_| BAD)?
            }
            if !intended.claim() {
                return Err(BAD);
            }
            m.finish("1/2-1/2", "draw claim");
        }
        "move" => {
            g.play(&input.uci.ok_or(BAD)?).map_err(|_| BAD)?;
            let settings = &m.settings;
            let inc = settings.increment * 1000;
            m.white_ms += inc;
            if g.end().is_none() {
                if g.claim() {
                    m.finish("1/2-1/2", "draw claim")
                } else {
                    let speed = engine_orchestrator::dataset::speed(&format!(
                        "{}+{}",
                        settings.seconds, settings.increment
                    ))
                    .ok_or(BAD)?;
                    let empirical_acpl = m.empirical.as_ref().and_then(|v| {
                        acpl(
                            v,
                            settings.opponent,
                            chess_core::phase(&g.pos, g.moves.len()),
                            speed,
                        )
                    });
                    let runtime = s.runtime().await;
                    let decision = runtime
                        .decide(
                            &g,
                            Player {
                                rating: settings.opponent,
                                opponent: settings.rating,
                                remaining: m.black_ms,
                                increment: inc,
                                seed: settings.seed,
                                profile: &settings.profile,
                                empirical_acpl,
                            },
                            None,
                        )
                        .await
                        .map_err(|_| DOWN)?;
                    m.black_ms = m.black_ms.saturating_sub(decision.elapsed_ms);
                    if m.black_ms == 0 {
                        m.finish(
                            if g.pos.has_insufficient_material(chess_core::Color::White) {
                                "1/2-1/2"
                            } else {
                                "1-0"
                            },
                            "time",
                        )
                    } else {
                        g.play(&decision.uci).map_err(|_| DOWN)?;
                        m.black_ms += inc;
                    }
                    m.last_search = Some(decision);
                }
            }
        }
        _ => return Err(BAD),
    }
    m.refresh(&g);
    store(&s, role, &mut m).await?;
    Ok(Json(m))
}
#[test]
fn server_clock() {
    assert_eq!(clock(100, 120), 0);
    assert_eq!(clock(300, -1), 300);
}
