use super::*;
use chess_core::{OPENINGS, Opening, behavior::Profile};
use engine_orchestrator::dataset::{BASE, Dataset, checksums};
#[derive(Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    version: i32,
    config: Config,
}
#[utoipa::path(get,path="/api/v1/config",responses((status=200,body=Settings)))]
pub async fn config(State(s): State<App>) -> Reply<Settings> {
    let rt = s.runtime().await;
    Ok(Json(Settings {
        version: rt.version,
        config: rt.config.clone(),
    }))
}
#[utoipa::path(put,path="/api/v1/config",request_body=Settings,responses((status=200,body=Settings),(status=409),(status=422)))]
pub async fn update(State(s): State<App>, Json(data): Json<Settings>) -> Reply<Settings> {
    let _edit = s.edit.try_lock().map_err(|_| BUSY)?;
    if !data.config.valid() {
        return Err(BAD);
    }
    if s.runtime().await.version != data.version {
        return Err(CONFLICT);
    }
    let version = data.version.checked_add(1).ok_or(BAD)?;
    let rt = Runtime::load(data.config.clone(), version, s.shared.clone())
        .await
        .map_err(|_| DOWN)?;
    let body = serde_json::to_value(&data.config).map_err(|_| BAD)?;
    if !persistence::publish(&s.db, "engine", "default", data.version, &body).await? {
        return Err(CONFLICT);
    }
    *s.engine.write().await = Arc::new(rt);
    Ok(Json(Settings {
        version,
        config: data.config,
    }))
}
#[utoipa::path(get,path="/api/v1/models",responses((status=200,body=Object)))]
pub async fn models(State(s): State<App>) -> Reply {
    let rt = s.runtime().await;
    let root = std::path::PathBuf::from(env::var("MODEL_DIR").unwrap_or("/models".into()));
    let mut available = Vec::new();
    for kind in ["rapid", "blitz"] {
        if tokio::fs::try_exists(root.join(format!("{kind}.json")))
            .await
            .unwrap_or(false)
        {
            available.push(kind)
        }
    }
    Ok(Json(
        json!({"active":rt.config.model,"version":"Maia 2 · 0.11.0","sha256":rt.model.sha,"max_error":rt.model.max_error,"available":available,"runtime":"ONNX Runtime 1.23.2 CPU"}),
    ))
}
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    kind: String,
    name: String,
    version: i32,
    body: Profile,
}
#[utoipa::path(get,path="/api/v1/profiles",params(Page),responses((status=200,body=[Snapshot])))]
pub async fn profiles(State(s): State<App>, Query(page): Query<Page>) -> Reply<Vec<Snapshot>> {
    let (l, o) = page.values();
    let rows:Vec<sqlx::types::Json<Snapshot>>=sqlx::query_scalar("SELECT to_jsonb(s)-'created_at' FROM snapshots s WHERE kind<>'engine' ORDER BY created_at DESC LIMIT $1 OFFSET $2").bind(l).bind(o).fetch_all(&s.db).await?;
    Ok(Json(rows.into_iter().map(|j| j.0).collect()))
}
#[utoipa::path(post,path="/api/v1/profiles",request_body=Snapshot,responses((status=200,body=Snapshot),(status=409)))]
pub async fn save_profile(State(s): State<App>, Json(mut p): Json<Snapshot>) -> Reply<Snapshot> {
    if !matches!(p.kind.as_str(), "behavior" | "rating")
        || p.name.trim().is_empty()
        || p.name.len() > 64
        || p.name.chars().any(char::is_control)
        || !(0..1_000_000).contains(&p.version)
        || !p.body.valid()
    {
        return Err(BAD);
    }
    games::empirical(&s, &p.body).await?;
    if !persistence::publish(
        &s.db,
        &p.kind,
        &p.name,
        p.version,
        &serde_json::to_value(&p.body).map_err(|_| BAD)?,
    )
    .await?
    {
        return Err(CONFLICT);
    }
    p.version += 1;
    Ok(Json(p))
}

#[utoipa::path(get,path="/api/v1/datasets",responses((status=200,body=[String])))]
pub async fn catalog(State(s): State<App>) -> Reply<Vec<String>> {
    let key = "neurochess:v1:local:lichess:sha256";
    if let Some(data) = s.shared.get(key).await
        && let Ok(months) = serde_json::from_str::<Vec<String>>(&data)
    {
        return Ok(Json(months));
    }
    let data = s
        .client
        .get(format!("{BASE}/sha256sums.txt"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| DOWN)?
        .text()
        .await
        .map_err(|_| DOWN)?;
    let list: Vec<_> = checksums(&data).into_iter().map(|(m, _)| m).collect();
    if list.is_empty() {
        return Err(DOWN);
    }
    s.shared.put(key, &json!(list).to_string(), 3600).await;
    Ok(Json(list))
}
#[utoipa::path(get,path="/api/v1/jobs",params(Page),responses((status=200,body=[Object])))]
pub async fn jobs(State(s): State<App>, Query(page): Query<Page>) -> Reply<Vec<Value>> {
    let (l, o) = page.values();
    Ok(Json(
        sqlx::query_scalar(
            "SELECT to_jsonb(j) FROM jobs j ORDER BY created_at DESC LIMIT $1 OFFSET $2",
        )
        .bind(l)
        .bind(o)
        .fetch_all(&s.db)
        .await?,
    ))
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct JobRequest {
    id: Uuid,
    config: Dataset,
}
#[utoipa::path(post,path="/api/v1/jobs",request_body=JobRequest,responses((status=200,body=Object)))]
pub async fn queue(State(s): State<App>, Json(input): Json<JobRequest>) -> Reply {
    if !input.config.valid() {
        return Err(BAD);
    }
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(710529)")
        .execute(&mut *tx)
        .await?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE state IN ('queued','processing','downloading')",
    )
    .fetch_one(&mut *tx)
    .await?;
    if count >= 16 {
        return Err(BUSY);
    }
    let sha = if input.config.month == "2013-01" {
        Some("aa40b3671fa3cf1072eb182892cd90b0e1e003a4a5943492f64b77e7f3fd1635")
    } else {
        None
    };
    let body = serde_json::to_value(&input.config).map_err(|_| BAD)?;
    let saved:Value=sqlx::query_scalar("INSERT INTO jobs(id,month,config,sha256) VALUES ($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET id=jobs.id RETURNING config").bind(input.id).bind(&input.config.month).bind(&body).bind(sha).fetch_one(&mut *tx).await?;
    if saved != body {
        return Err(CONFLICT);
    }
    tx.commit().await?;
    Ok(Json(json!({"id":input.id})))
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Command {
    action: String,
}
#[utoipa::path(post,path="/api/v1/jobs/{id}",params(("id"=Uuid,Path)),request_body=Command,responses((status=200,body=Object),(status=409)))]
pub async fn control(
    State(s): State<App>,
    Path(id): Path<Uuid>,
    Json(cmd): Json<Command>,
) -> Reply {
    let (next, prior) = match cmd.action.as_str() {
        "pause" => ("paused", vec!["processing", "downloading", "queued"]),
        "cancel" => (
            "cancelled",
            vec!["processing", "downloading", "queued", "paused", "failed"],
        ),
        "resume" => ("queued", vec!["paused", "failed"]),
        _ => return Err(BAD),
    };
    let result =
        sqlx::query("UPDATE jobs SET state=$1,updated_at=now() WHERE id=$2 AND state=ANY($3)")
            .bind(next)
            .bind(id)
            .bind(prior)
            .execute(&s.db)
            .await?;
    if result.rows_affected() == 0 {
        return Err(CONFLICT);
    }
    Ok(Json(json!({"state":next})))
}
#[derive(Deserialize, utoipa::IntoParams)]
pub struct Filter {
    q: Option<String>,
    offset: Option<usize>,
}
#[utoipa::path(get,path="/api/v1/openings",params(Filter),responses((status=200,body=[Opening])))]
pub async fn openings(Query(filter): Query<Filter>) -> Reply<Vec<&'static Opening>> {
    let q = filter.q.unwrap_or_default().to_lowercase();
    if q.len() > 80 {
        return Err(BAD);
    }
    let mut items: Vec<_> = OPENINGS
        .values()
        .filter(|o| {
            o.name.to_lowercase().contains(&q)
                || o.eco.to_lowercase().contains(&q)
                || o.line.to_lowercase().contains(&q)
        })
        .collect();
    items.sort_by_key(|o| (o.eco, o.name, o.line));
    Ok(Json(
        items
            .into_iter()
            .skip(filter.offset.unwrap_or_default())
            .take(50)
            .collect(),
    ))
}
