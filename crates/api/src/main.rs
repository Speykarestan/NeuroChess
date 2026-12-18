mod auth;
mod games;
mod management;
mod metrics;
mod studies;
use auth::Role;
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderValue, Method, StatusCode},
    middleware,
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use engine_orchestrator::{Config, Runtime};
use persistence::Shared;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{env, net::SocketAddr, sync::Arc, time::Duration};
use tokio::sync::{Mutex, RwLock, Semaphore};
use utoipa::{OpenApi, ToSchema};
use uuid::Uuid;

#[derive(Clone)]
struct App {
    db: PgPool,
    shared: Shared,
    engine: Arc<RwLock<Arc<Runtime>>>,
    access: Arc<auth::Access>,
    metrics: Arc<metrics::Metrics>,
    heavy: Arc<Semaphore>,
    edit: Arc<Mutex<()>>,
    client: reqwest::Client,
}
impl App {
    async fn runtime(&self) -> Arc<Runtime> {
        self.engine.read().await.clone()
    }
}
#[derive(Debug)]
struct Fault(StatusCode, &'static str);
type Reply<T = Value> = Result<Json<T>, Fault>;
const BAD: Fault = Fault(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Fault = Fault(StatusCode::NOT_FOUND, "not_found");
const CONFLICT: Fault = Fault(StatusCode::CONFLICT, "version_conflict");
const BUSY: Fault = Fault(StatusCode::TOO_MANY_REQUESTS, "busy");
const DOWN: Fault = Fault(StatusCode::SERVICE_UNAVAILABLE, "unavailable");
impl IntoResponse for Fault {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
impl From<sqlx::Error> for Fault {
    fn from(e: sqlx::Error) -> Self {
        if matches!(e, sqlx::Error::RowNotFound) {
            MISSING
        } else {
            tracing::error!(kind=?std::mem::discriminant(&e),"database operation failed");
            DOWN
        }
    }
}
#[derive(Deserialize, utoipa::IntoParams)]
#[serde(deny_unknown_fields)]
struct Page {
    offset: Option<u32>,
    limit: Option<u32>,
}
impl Page {
    fn values(&self) -> (i64, i64) {
        (
            self.limit.unwrap_or(30).clamp(1, 100).into(),
            self.offset.unwrap_or_default().min(100000).into(),
        )
    }
}
#[utoipa::path(get,path="/api/v1/health",responses((status=200,body=Object)))]
async fn health() -> Json<Value> {
    Json(json!({"live":true}))
}
#[utoipa::path(get,path="/api/v1/ready",responses((status=200,body=Object),(status=503)))]
async fn ready(State(s): State<App>) -> Reply {
    let rt = s.runtime().await;
    if rt
        .pool
        .stats
        .healthy
        .load(std::sync::atomic::Ordering::Relaxed)
        == 0
    {
        return Err(DOWN);
    }
    sqlx::query("SELECT 1").execute(&s.db).await?;
    Ok(Json(json!({"ready":true})))
}
#[derive(OpenApi)]
#[openapi(paths(health,ready,auth::login,auth::logout,metrics::status,metrics::prom,
 management::config,management::update,management::profiles,management::save_profile,management::catalog,management::jobs,management::queue,management::control,management::openings,management::models,
 games::create,games::get_game,games::act,games::recent,studies::analysis,studies::coach,studies::calibrate,studies::benchmark,studies::reports),
 components(schemas(Config,chess_core::behavior::Profile,chess_core::behavior::Style,chess_core::Ply,engine_orchestrator::Decision,engine_orchestrator::study::Review,chess_core::evaluation::Quality,engine_orchestrator::dataset::Dataset)),
 modifiers(&Security))]
struct Contract;
struct Security;
impl utoipa::Modify for Security {
    fn modify(&self, api: &mut utoipa::openapi::OpenApi) {
        use utoipa::openapi::security::*;
        if let Some(c) = api.components.as_mut() {
            c.add_security_scheme(
                "bearer",
                SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer)),
            )
        }
        api.security = Some(vec![SecurityRequirement::new(
            "bearer",
            Vec::<String>::new(),
        )]);
        for (path, item) in &mut api.paths.paths {
            if (path.ends_with("/health") || path.ends_with("/ready"))
                && let Some(op) = item.get.as_mut()
            {
                op.security = Some(Vec::new());
            }
        }
    }
}
async fn schema() -> Json<utoipa::openapi::OpenApi> {
    Json(Contract::openapi())
}
async fn docs() -> Html<&'static str> {
    Html(include_str!("docs.html"))
}
fn router(s: App, origin: HeaderValue) -> Router {
    let api = Router::new()
        .route("/sessions", post(auth::login).delete(auth::logout))
        .route("/status", get(metrics::status))
        .route("/metrics", get(metrics::prom))
        .route("/config", get(management::config).put(management::update))
        .route("/models", get(management::models))
        .route(
            "/profiles",
            get(management::profiles).post(management::save_profile),
        )
        .route("/datasets", get(management::catalog))
        .route("/jobs", get(management::jobs).post(management::queue))
        .route("/jobs/{id}", post(management::control))
        .route("/openings", get(management::openings))
        .route("/games", get(games::recent).post(games::create))
        .route("/games/{id}", get(games::get_game).post(games::act))
        .route("/analysis", post(studies::analysis))
        .route("/training/position", post(studies::coach))
        .route("/calibration", post(studies::calibrate))
        .route("/benchmarks", post(studies::benchmark))
        .route("/reports/{kind}", get(studies::reports))
        .route_layer(middleware::from_fn_with_state(s.clone(), auth::authorize))
        .route("/health", get(health))
        .route("/ready", get(ready));
    Router::new()
        .nest("/api/v1", api)
        .route("/health", get(health))
        .route("/ready", get(ready))
        .route("/openapi.json", get(schema))
        .route("/swagger-ui", get(docs))
        .layer(DefaultBodyLimit::max(160 * 1024))
        .layer(
            tower_http::cors::CorsLayer::new()
                .allow_origin(origin)
                .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
                .allow_headers([
                    axum::http::header::AUTHORIZATION,
                    axum::http::header::CONTENT_TYPE,
                ]),
        )
        .layer(middleware::from_fn_with_state(s.clone(), metrics::observe))
        .with_state(s)
}
async fn shutdown() {
    #[cfg(unix)]
    {
        if let Ok(mut term) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            tokio::select! {_=term.recv()=>(),_=tokio::signal::ctrl_c()=>()};
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
#[tokio::main(worker_threads = 3)]
async fn main() -> anyhow::Result<()> {
    match env::args().nth(1).as_deref() {
        Some("migrate") => return persistence::provision().await,
        Some("probe") => {
            reqwest::Client::new()
                .get("http://127.0.0.1:8080/ready")
                .timeout(Duration::from_secs(3))
                .send()
                .await?
                .error_for_status()?;
            return Ok(());
        }
        Some("schema") => {
            println!("{}", Contract::openapi().to_pretty_json()?);
            return Ok(());
        }
        _ => {}
    }
    persistence::logs();
    let start = std::time::Instant::now();
    let db = persistence::database().await?;
    let shared = Shared::new(&env::var("REDIS_URL")?)?;
    let (version, config) = persistence::latest(&db, "engine", "default").await?;
    let engine = Runtime::load(serde_json::from_value(config)?, version, shared.clone()).await?;
    tokio::task::spawn_blocking(|| chess_core::OPENINGS.len()).await?;
    let access = Arc::new(auth::Access::load()?);
    let metrics = metrics::Metrics::start(start.elapsed());
    let app = App {
        db,
        shared,
        engine: Arc::new(RwLock::new(Arc::new(engine))),
        metrics,
        access,
        heavy: Arc::new(Semaphore::new(1)),
        edit: Arc::new(Mutex::new(())),
        client: reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(25))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
    };
    let bind = env::var("API_BIND").unwrap_or("127.0.0.1:8080".into());
    let origin = env::var("DASHBOARD_ORIGIN")
        .unwrap_or("http://localhost:3000".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!(%bind,"ready");
    axum::serve(
        listener,
        router(app, origin).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    tokio::time::sleep(Duration::from_millis(300)).await;
    Ok(())
}
