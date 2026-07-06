//! HTTP handlers. Sync endpoints store/serve raw events; read endpoints fetch
//! a user's streams and project them through savi-core's Level-2 functions.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::Json;
use savi_core::encounter::LearningAction;
use savi_core::sync::{EventBatch, PushResponse};
use savi_core::vocab::{report_over, BucketReport};
use serde::Deserialize;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::SettingRow;
use crate::AppState;

pub async fn health() -> &'static str {
    "ok"
}

/// `GET /v2/info` — build identification: the global semver (workspace
/// version, synced from the root package.json), the git SHA, and the build
/// time. Unauthenticated like health (nothing user-specific; answers "what is
/// deployed?" with one curl). Health stays a bare "ok" — Cloud Run probes it.
pub async fn info() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "service": "savi-cloud",
        "version": env!("CARGO_PKG_VERSION"),
        "gitSha": env!("SAVI_GIT_SHA"),
        "builtAt": env!("SAVI_BUILT_AT"),
    }))
}

/// `POST /v2/events` — idempotent batch ingest for the authenticated user.
pub async fn post_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(batch): Json<EventBatch>,
) -> ApiResult<Json<PushResponse>> {
    Ok(Json(state.store.ingest(&user, batch).await?))
}

/// `GET /v2/words/{lang}/report` — the New/WordBox projection, computed in the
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

/// `GET /v2/settings` — every mutable setting for the authenticated user.
/// Settings are the deliberate LWW exception to the append-only event model
/// (CLAUDE.md: "mutable bits are last-write-wins").
pub async fn get_settings(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let settings = state.store.settings(&user).await?;
    Ok(Json(serde_json::json!({ "settings": settings })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutSettingBody {
    value: serde_json::Value,
    /// Client clock, the LWW tiebreaker. Ties accept (`>=`) — see the store.
    updated_at_ms: i64,
}

/// Keys are app-defined names ("audioSync"), not user text — reject anything
/// that couldn't be one so junk rows can't accumulate under a stolen JWT.
fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// `PUT /v2/settings/{key}` — last-write-wins upsert. Always answers with the
/// winning row, so a client that lost the race converges without a re-fetch.
pub async fn put_setting(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(body): Json<PutSettingBody>,
) -> ApiResult<Json<SettingRow>> {
    if !valid_setting_key(&key) {
        return Err(ApiError::bad_request("invalid setting key"));
    }
    // Cap the value size: settings are small config objects, not blob storage.
    const MAX_VALUE_BYTES: usize = 16 * 1024;
    if serde_json::to_vec(&body.value).map(|v| v.len()).unwrap_or(usize::MAX) > MAX_VALUE_BYTES {
        return Err(ApiError::bad_request("setting value too large (16 KiB max)"));
    }
    let row = state.store.put_setting(&user, &key, body.value, body.updated_at_ms).await?;
    Ok(Json(row))
}

/// `POST /v2/words/mark-known` — record a one-tap "I know this" as a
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
