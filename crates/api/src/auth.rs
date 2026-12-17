use super::*;
use axum::{
    extract::{ConnectInfo, Request},
    http::{Uri, header::AUTHORIZATION},
    middleware::Next,
};
use moka::future::Cache;
use persistence::hash;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Instant,
};
use subtle::ConstantTimeEq;

#[derive(Clone, Copy, Debug, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Operator,
    Viewer,
    Metrics,
}
impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Operator => "operator",
            Self::Viewer => "viewer",
            Self::Metrics => "metrics",
        }
    }
    fn permits(self, path: &str, method: &Method) -> bool {
        if path == "/metrics" {
            return self == Self::Metrics || self == Self::Admin;
        }
        if self == Self::Metrics {
            return false;
        }
        if method == Method::GET || path == "/sessions" {
            return true;
        }
        if path == "/config" {
            return self == Self::Admin;
        }
        matches!(self, Self::Operator | Self::Admin)
    }
}
pub struct Access {
    keys: Vec<(String, Role)>,
    sessions: Cache<String, Role>,
    local: Cache<String, Arc<AtomicU64>>,
    start: Instant,
}
impl Access {
    pub fn load() -> anyhow::Result<Self> {
        let mut keys = Vec::new();
        for role in [Role::Admin, Role::Operator, Role::Viewer, Role::Metrics] {
            let name = role.name();
            let key = env::var(format!("NC_{}_KEY", name.to_uppercase()))
                .or_else(|_| std::fs::read_to_string(format!("/keys/{name}")))?;
            anyhow::ensure!(
                key.trim().len() >= 32 && !keys.iter().any(|(s, _)| *s == hash(key.trim())),
                "invalid or duplicate access key"
            );
            keys.push((hash(key.trim()), role))
        }
        Ok(Self {
            keys,
            sessions: Cache::builder()
                .max_capacity(512)
                .time_to_live(Duration::from_secs(3600))
                .build(),
            local: Cache::builder()
                .max_capacity(4096)
                .time_to_live(Duration::from_secs(65))
                .build(),
            start: Instant::now(),
        })
    }
    async fn allow(&self, id: &str, max: u64) -> bool {
        let key = format!("{}:{}", hash(id), self.start.elapsed().as_secs() / 60);
        self.local
            .get_with(key, async { Arc::new(AtomicU64::default()) })
            .await
            .fetch_add(1, Ordering::Relaxed)
            < max
    }
}
#[derive(Clone)]
pub struct Token(String);
pub async fn authorize(
    State(s): State<App>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    mut req: Request,
    next: Next,
) -> Result<Response, Fault> {
    let uri: &Uri = req.uri();
    let path = uri
        .path()
        .strip_prefix("/api/v1")
        .unwrap_or(uri.path())
        .to_owned();
    let login = path == "/sessions" && req.method() == Method::POST;
    let key = format!("{}:{login}", addr.ip());
    if !s.access.allow(&key, if login { 15 } else { 600 }).await {
        return Err(BUSY);
    }
    let denied = Fault(StatusCode::UNAUTHORIZED, "unauthorized");
    let digest = hash(
        req.headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .unwrap_or_default(),
    );
    let role = if login || path == "/metrics" {
        s.access
            .keys
            .iter()
            .find(|(k, _)| bool::from(k.as_bytes().ct_eq(digest.as_bytes())))
            .map(|p| p.1)
    } else {
        s.access.sessions.get(&digest).await
    }
    .ok_or(denied)?;
    if !role.permits(&path, req.method()) {
        return Err(Fault(StatusCode::FORBIDDEN, "forbidden"));
    }
    let mutation = req.method() != Method::GET;
    if mutation {
        let count = s
            .shared
            .count(&format!("neurochess:v1:local:limit:{}", role.name()))
            .await;
        if count.is_some_and(|n| n > 180)
            || !s
                .access
                .allow(role.name(), if count.is_none() { 60 } else { 180 })
                .await
        {
            return Err(BUSY);
        }
    }
    let id = req
        .extensions()
        .get::<Uuid>()
        .copied()
        .unwrap_or_else(Uuid::new_v4);
    let method = req.method().clone();
    req.extensions_mut().insert(role);
    req.extensions_mut().insert(Token(digest));
    let response = next.run(req).await;
    if mutation && response.status().is_success() {
        let action = format!("{method} {path}");
        tracing::info!(%id,actor=role.name(),%action,"mutation");
        if sqlx::query("INSERT INTO audit VALUES ($1,$2,$3,now())")
            .bind(id)
            .bind(role.name())
            .bind(action)
            .execute(&s.db)
            .await
            .is_err()
        {
            tracing::error!(%id,"audit write failed")
        }
    }
    Ok(response)
}
#[derive(Serialize, ToSchema)]
pub struct Session {
    token: String,
    role: Role,
    expires_in: u32,
}
#[utoipa::path(post,path="/api/v1/sessions",responses((status=200,body=Session),(status=401)))]
pub async fn login(State(s): State<App>, Extension(role): Extension<Role>) -> Reply<Session> {
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    s.access.sessions.insert(hash(&token), role).await;
    Ok(Json(Session {
        token,
        role,
        expires_in: 3600,
    }))
}
#[utoipa::path(delete,path="/api/v1/sessions",responses((status=204)))]
pub async fn logout(State(s): State<App>, Extension(token): Extension<Token>) -> StatusCode {
    s.access.sessions.invalidate(&token.0).await;
    StatusCode::NO_CONTENT
}
#[test]
fn permissions() {
    assert!(!Role::Viewer.permits("/jobs", &Method::POST));
    assert!(!Role::Operator.permits("/config", &Method::PUT));
    assert!(Role::Operator.permits("/games", &Method::POST));
    assert!(!Role::Metrics.permits("/status", &Method::GET));
}
