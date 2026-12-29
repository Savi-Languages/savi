use super::{
    analyze, enabled, json, now_ms, status, valid_line, ApiError, ApiResult,
    AppState, Arc, AuthUser, Job, Json, Path, SaveItem, State, Value,
};

pub(super) async fn consent(s: &AppState, job: &Job) -> anyhow::Result<bool> {
    let settings = s.store.settings(&job.user).await?;
    let on = |key: &str| settings.get(key).is_some_and(|v| v.value == true);
    Ok(on("saviBackgroundReview")
        && (!job.interested || on("saviSavePausedHovers"))
        && (!job.requires_transcript_sync
            || settings
                .get("transcriptSync")
                .is_some_and(|v| v.value["enabled"] == true)))
}

pub async fn tick(s: Arc<AppState>) -> anyhow::Result<bool> {
    tick_lane(s, false).await
}

async fn tick_lane(
    s: Arc<AppState>,
    interested_only: bool,
) -> anyhow::Result<bool> {
    let Some(job) = s
        .store
        .review_claim(now_ms(), 240_000, interested_only)
        .await?
    else {
        return Ok(false);
    };
    if !consent(&s, &job).await? {
        s.store
            .review_finish(&job, None, Some("disabled".into()), now_ms())
            .await?;
        return Ok(true);
    }
    if job.analysis.is_some() {
        s.store.review_publish(&job.user, &job.id, now_ms()).await?;
        return Ok(true);
    }
    let result = analyze(s.clone(), &job).await;
    let (value, error) = match result {
        Ok(a) => (Some(a), None),
        Err(e) => (None, Some(e)),
    };
    if s.store.review_finish(&job, value, error, now_ms()).await? {
        s.store.review_reconcile(&job).await?;
        s.store.review_publish(&job.user, &job.id, now_ms()).await?;
    }
    Ok(true)
}

/// One scheduler invocation. PostgreSQL owns the cursors, retries and
/// claim limits. Nothing waits around for the next eligible job.
pub async fn drain(s: Arc<AppState>) -> anyhow::Result<usize> {
    use std::time::Duration;
    tokio::time::timeout(Duration::from_secs(210), async {
        // Reading ingestion and pending claims fail independently.
        // One reserved hover lane and three general claims share the same
        // database ceiling even when scheduled invocations overlap.
        let (ingest, hover, a, b, c) = tokio::join!(
            s.store.review_ingest_reading(now_ms()),
            tick_lane(s.clone(), true),
            tick(s.clone()),
            tick(s.clone()),
            tick(s.clone()),
        );
        ingest?;
        let claims = [hover?, a?, b?, c?];
        s.store.review_worker_heartbeat(now_ms()).await?;
        Ok(claims.into_iter().filter(|claimed| *claimed).count())
    })
    .await
    .map_err(|_| anyhow::anyhow!("review batch deadline exceeded"))?
}

// Wait for a real scheduler run before offering new opt-ins. Allow up to
// three five-minute scheduling intervals while the service is cold.
pub(crate) fn worker_ready(seen: Option<i64>, now: i64) -> bool {
    seen.is_some_and(|at| now.saturating_sub(at) <= 900_000)
}

pub(crate) fn worker_status(seen: Option<i64>, now: i64) -> &'static str {
    match seen {
        Some(at) if now.saturating_sub(at) <= 300_000 => "healthy",
        _ => "idle",
    }
}

/// A cold service has no heartbeat obligation. Monitor scheduled executions
/// separately from storage availability and the last completed batch.
pub async fn worker_health(
    State(s): State<Arc<AppState>>,
) -> (axum::http::StatusCode, Json<Value>) {
    let status = match s.store.review_worker_seen().await {
        Ok(seen) => worker_status(seen, now_ms()),
        Err(_) => "storage_unavailable",
    };
    (
        if status != "storage_unavailable" {
            axum::http::StatusCode::OK
        } else {
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        },
        Json(json!({"status":status})),
    )
}

pub async fn retry(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    if !enabled(&s, &user).await? {
        return Err(ApiError::bad_request("Background review is disabled"));
    }
    Ok(Json(
        json!({"queued":s.store.review_retry(&user,&id).await?}),
    ))
}

/// Retry every failed/deferred job for this account, including those outside
/// the recent activity sample. No other account or completed job is touched.
pub async fn retry_failed(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Value>> {
    if !enabled(&s, &user).await? {
        return Err(ApiError::bad_request("Background review is disabled"));
    }
    Ok(Json(
        json!({"queued":s.store.review_retry_failed(&user).await?}),
    ))
}

/// Explicitly re-analyze historical vocabulary without rewriting its grades.
pub async fn reconcile_legacy(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Value>> {
    if !enabled(&s, &user).await? {
        return Err(ApiError::bad_request("Background review is disabled"));
    }
    let items = s.store.watch_review_list(&user).await?;
    let mut queued = 0;
    for i in items.into_iter().filter(|i| {
        i.lang == "ja"
            && i.learning_kind == "vocabulary"
            && i.learning_point.is_none()
    }) {
        let line: SaveItem = serde_json::from_value(json!({
            "lang":i.lang,
            "episodeId":i.episode_id,
            "show":i.show,
            "episodeTitle":i.episode_title,
            "lineStartMs":i.line_start_ms,
            "lineEndMs":i.line_end_ms,
            "lineText":i.line_text,
            "context":i.context,
            "kind":"hover"
        }))
        .map_err(|_| ApiError::internal("Invalid stored source"))?;
        if valid_line(&line) {
            s.store.review_enqueue(Job::stored(&user, line)).await?;
            if i.state == "scheduled" {
                s.store
                    .watch_review_action(
                        &user,
                        crate::watch_review::WatchAction {
                            id: uuid::Uuid::new_v4(),
                            item_id: i.id,
                            action: "candidate".into(),
                            at_ms: now_ms(),
                        },
                        20,
                    )
                    .await?;
            }
            queued += 1;
        }
    }
    Ok(Json(
        json!({"queued":queued,"ambiguousMappings":"preserved_for_inspection"}),
    ))
}

pub(crate) fn daily_limit(name: &str, fallback: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(fallback)
        .clamp(0, 10000)
}
