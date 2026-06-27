//! HTTP handlers. Sync endpoints store/serve raw events; read endpoints fetch
//! a user's streams and project them through savi-core's Level-2 functions.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::Json;
use savi_core::encounter::LearningAction;
use savi_core::sync::{EventBatch, PulledEvents, PushResponse};
use savi_core::vocab::{report_over, BucketReport};
use serde::Deserialize;

use crate::auth::AuthUser;
use crate::error::ApiResult;
use crate::AppState;

pub async fn health() -> &'static str {
    "ok"
}

/// `POST /v1/events` — idempotent batch ingest for the authenticated user.
pub async fn post_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(batch): Json<EventBatch>,
) -> ApiResult<Json<PushResponse>> {
    Ok(Json(state.store.ingest(&user, batch).await?))
}

#[derive(Deserialize)]
pub struct PullQuery {
    /// Highest server `seq` already pulled; 0 (or absent) means from the start.
    #[serde(default)]
    since: i64,
}

/// `GET /v1/events?since=<seq>` — events authored by/for this user after the
/// cursor, ordered by `seq`.
pub async fn get_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<PullQuery>,
) -> ApiResult<Json<PulledEvents>> {
    Ok(Json(state.store.pull(&user, q.since).await?))
}

/// `GET /api/words/{lang}/report` — the New/WordBox projection, computed in the
/// cloud with the exact code the daemon runs locally. Path mirrors the daemon
/// so the shared UI's ApiClient hits either backend unchanged. Languages
/// without an analyzer contribute actions only (no exposures).
pub async fn get_words_report(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<BucketReport>> {
    let (encs, acts) = state.store.streams(&user, &lang).await?;
    let report = match state.analyzers.get(&lang) {
        Some(analyzer) => report_over(&lang, &encs, &acts, |e| {
            analyzer.reportable_lemmas(&e.surface).into_iter().next().map(|t| t.lemma)
        }),
        None => report_over(&lang, &encs, &acts, |_| None),
    };
    Ok(Json(report))
}

#[derive(Deserialize)]
pub struct MarkKnownBody {
    lang: String,
    lemma: String,
}

/// `POST /api/words/mark-known` — record a one-tap "I know this" as a
/// `marked_known` action for the authenticated user, then ingest it. The web
/// client writes straight to the cloud (the daemon writes locally and syncs);
/// the path mirrors the daemon so the shared UI is unchanged.
pub async fn post_mark_known(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<MarkKnownBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let action = LearningAction::marked_known(&body.lang, &body.lemma);
    state
        .store
        .ingest(&user, EventBatch { encounters: vec![], actions: vec![action] })
        .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
