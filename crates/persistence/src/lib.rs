use redis::{
    AsyncCommands,
    aio::{ConnectionManager, ConnectionManagerConfig},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx_postgres::{PgPool, PgPoolOptions};
use std::{env, sync::Arc, time::Duration};
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};
use uuid::Uuid;

pub fn logs() {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();
}
pub fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub async fn database() -> anyhow::Result<PgPool> {
    let db = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(3))
        .connect(&env::var("DATABASE_URL")?)
        .await?;
    if env::var("NC_MIGRATED").as_deref() == Ok("1") {
        return Ok(db);
    }
    let migrations = env::var_os("MIGRATIONS_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations")
        });
    sqlx_core::migrate::Migrator::new(migrations.as_path())
        .await?
        .run(&db)
        .await?;
    Ok(db)
}
/// Compose only. Share no schema-owner credentials with long-running clients.
pub async fn provision() -> anyhow::Result<()> {
    let db = database().await?;
    let mut tx = db.begin().await?;
    for (role, file) in [("nc_api", "api_db"), ("nc_worker", "worker_db")] {
        let password = std::fs::read_to_string(format!("/keys/{file}"))?;
        anyhow::ensure!(
            password.len() == 64 && password.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid database secret"
        );
        sqlx::query(
            "SELECT set_config('neuro.role_name',$1,true),set_config('neuro.login_key',$2,true)",
        )
        .bind(role)
        .bind(password)
        .execute(&mut *tx)
        .await?;
        sqlx::query("DO $block$ DECLARE role_name text := current_setting('neuro.role_name');
            BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
              EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L',role_name,current_setting('neuro.login_key'));
            END IF; END $block$").execute(&mut *tx).await?;
    }
    sqlx::raw_sql(
        "GRANT SELECT, INSERT ON snapshots, reports TO nc_api;
        GRANT INSERT ON audit TO nc_api;
        GRANT SELECT, INSERT, UPDATE ON games,jobs TO nc_api;
        GRANT SELECT, UPDATE ON jobs TO nc_worker;
        GRANT SELECT, INSERT ON ingested TO nc_worker;",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
pub async fn latest(db: &PgPool, kind: &str, name: &str) -> sqlx::Result<(i32, Value)> {
    sqlx::query_as("SELECT version,body FROM snapshots WHERE kind=$1 AND name=$2 ORDER BY version DESC LIMIT 1")
 .bind(kind).bind(name).fetch_one(db).await
}
pub async fn publish(
    db: &PgPool,
    kind: &str,
    name: &str,
    prior: i32,
    body: &Value,
) -> sqlx::Result<bool> {
    Ok(sqlx::query("INSERT INTO snapshots(kind,name,version,body)
 SELECT $1,$2,$3+1,$4 WHERE COALESCE((SELECT max(version) FROM snapshots WHERE kind=$1 AND name=$2),0)=$3
 ON CONFLICT DO NOTHING").bind(kind).bind(name).bind(prior).bind(body).execute(db).await?.rows_affected()==1)
}
pub async fn report(
    db: &PgPool,
    kind: &str,
    owner: &str,
    id: Uuid,
    body: &Value,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO reports(id,kind,owner,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(kind)
    .bind(owner)
    .bind(body)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Clone)]
pub struct Shared {
    client: redis::Client,
    state: Arc<Mutex<(Option<ConnectionManager>, Instant)>>,
}
impl Shared {
    pub fn new(url: &str) -> redis::RedisResult<Self> {
        Ok(Self {
            client: redis::Client::open(url)?,
            state: Arc::new(Mutex::new((None, Instant::now()))),
        })
    }
    async fn connection(&self) -> Option<ConnectionManager> {
        let mut guard = self.state.try_lock().ok()?;
        if guard.1 > Instant::now() {
            return None;
        }
        if let Some(conn) = &guard.0 {
            return Some(conn.clone());
        }
        guard.1 = Instant::now() + Duration::from_secs(5);
        drop(guard);
        let config = ConnectionManagerConfig::new()
            .set_number_of_retries(0)
            .set_connection_timeout(Some(Duration::from_millis(100)))
            .set_response_timeout(Some(Duration::from_millis(125)));
        let conn = timeout(
            Duration::from_millis(150),
            self.client.get_connection_manager_with_config(config),
        )
        .await
        .ok()?
        .ok()?;
        *self.state.lock().await = (Some(conn.clone()), Instant::now());
        Some(conn)
    }
    async fn finish<T>(&self, r: redis::RedisResult<T>) -> Option<T> {
        if r.is_err() {
            *self.state.lock().await = (None, Instant::now() + Duration::from_secs(5));
            tracing::warn!("redis circuit open");
        }
        r.ok()
    }
    pub async fn ping(&self) -> bool {
        let Some(mut c) = self.connection().await else {
            return false;
        };
        self.finish(redis::cmd("PING").query_async::<String>(&mut c).await)
            .await
            .is_some()
    }
    pub async fn get(&self, key: &str) -> Option<String> {
        let mut c = self.connection().await?;
        self.finish(c.get::<_, Option<String>>(key).await)
            .await
            .flatten()
    }
    pub async fn put(&self, key: &str, data: &str, ttl: u64) {
        if let Some(mut c) = self.connection().await {
            self.finish(c.set_ex::<_, _, ()>(key, data, ttl).await)
                .await;
        }
    }
    pub async fn count(&self, key: &str) -> Option<u64> {
        let mut c = self.connection().await?;
        let script = redis::Script::new(
            "local n=redis.call('INCR',KEYS[1]) if n==1 then redis.call('EXPIRE',KEYS[1],60) end return n",
        );
        self.finish(script.key(key).invoke_async(&mut c).await)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn outage_is_bounded() -> anyhow::Result<()> {
        let cache = Shared::new("redis://127.0.0.1:1/")?;
        let now = Instant::now();
        assert!(!cache.ping().await);
        assert!(cache.get("test").await.is_none());
        assert!(now.elapsed() < Duration::from_secs(1));
        Ok(())
    }
    #[tokio::test]
    #[ignore = "requires isolated PostgreSQL and Redis"]
    async fn stores() -> anyhow::Result<()> {
        let db = database().await?;
        let key = Uuid::new_v4().to_string();
        let (a, b) = tokio::join!(
            publish(&db, "rating", &key, 0, &Value::Null),
            publish(&db, "rating", &key, 0, &Value::Null)
        );
        assert_ne!(a?, b?);
        assert_eq!(latest(&db, "rating", &key).await?.0, 1);
        sqlx::query("DELETE FROM snapshots WHERE kind='rating' AND name=$1 AND body='null'::jsonb")
            .bind(&key)
            .execute(&db)
            .await?;
        let cache = Shared::new(&env::var("REDIS_URL")?)?;
        assert!(cache.ping().await);
        cache.put(&key, "test", 1).await;
        assert_eq!(cache.get(&key).await.as_deref(), Some("test"));
        tokio::time::sleep(Duration::from_millis(1100)).await;
        assert!(cache.get(&key).await.is_none());
        Ok(())
    }
}
