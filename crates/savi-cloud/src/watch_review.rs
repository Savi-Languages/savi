//! Whole-line interests and curated expressions. Separate from proficiency:
//! neither saving a line nor revisiting it asserts knowledge of all its words.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    pub id: String,
    pub lang: String,
    pub episode_id: String,
    pub show: String,
    pub episode_title: String,
    pub line_start_ms: i64,
    pub line_end_ms: i64,
    pub line_text: String,
    pub focus: String,
    pub meaning: String,
    pub reason: String,
    pub kind: String,
    pub created_at_ms: i64,
    pub due_at_ms: i64,
    pub dismissed: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveItem {
    lang: String,
    episode_id: String,
    #[serde(default)]
    show: String,
    #[serde(default)]
    episode_title: String,
    line_start_ms: i64,
    line_end_ms: i64,
    line_text: String,
    #[serde(default)]
    focus: String,
    #[serde(default)]
    meaning: String,
    #[serde(default)]
    reason: String,
    kind: String,
    #[serde(default)]
    dwell_ms: i64,
}
pub async fn list(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let enabled = s
        .store
        .settings(&user)
        .await?
        .get("saviSavePausedHovers")
        .is_some_and(|r| r.value == true);
    Ok(Json(
        serde_json::json!({"items":s.store.watch_review_list(&user).await?,"savePausedHovers":enabled}),
    ))
}
pub async fn save(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<SaveItem>,
) -> ApiResult<Json<WatchItem>> {
    if b.lang.is_empty()
        || b.lang.len() > 20
        || b.episode_id.is_empty()
        || b.episode_id.len() > 256
        || b.line_text.trim().is_empty()
        || b.line_text.len() > 16000
        || b.focus.len() > 512
        || b.meaning.len() > 8000
        || b.reason.len() > 2000
        || b.show.len() > 512
        || b.episode_title.len() > 512
        || b.line_start_ms < 0
        || b.line_end_ms <= b.line_start_ms
        || b.line_end_ms - b.line_start_ms > 120000
        || !matches!(b.kind.as_str(), "learn" | "refresh" | "hover")
        || (b.kind == "hover" && b.dwell_ms < 1500)
    {
        return Err(ApiError::bad_request(
            "Invalid review line or hover shorter than 1.5 seconds",
        ));
    }
    if b.kind == "hover"
        && !s
            .store
            .settings(&user)
            .await?
            .get("saviSavePausedHovers")
            .is_some_and(|r| r.value == true)
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Paused-hover saving is disabled",
        ));
    }
    let key = serde_json::to_vec(&(
        b.lang.as_str(),
        b.episode_id.as_str(),
        b.line_start_ms,
        b.focus.trim(),
    ))
    .unwrap();
    let id = format!("{:x}", Sha256::digest(key));
    let now = savi_core::event::now_ms();
    let item = WatchItem {
        id,
        lang: b.lang,
        episode_id: b.episode_id,
        show: b.show,
        episode_title: b.episode_title,
        line_start_ms: b.line_start_ms,
        line_end_ms: b.line_end_ms,
        line_text: b.line_text,
        focus: b.focus,
        meaning: b.meaning,
        reason: b.reason,
        kind: b.kind,
        created_at_ms: now,
        due_at_ms: now,
        dismissed: false,
    };
    Ok(Json(s.store.watch_review_save(&user, item).await?))
}
#[derive(Deserialize)]
pub struct Rate {
    rating: String,
}
pub async fn rate(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<Rate>,
) -> ApiResult<Json<WatchItem>> {
    let now = savi_core::event::now_ms();
    let (due, dismissed) = match b.rating.as_str() {
        "again" => (now + 600000, false),
        "good" => (now + 3 * 86400000, false),
        "dismiss" => (now, true),
        "restore" => (now, false),
        _ => return Err(ApiError::bad_request("Unknown review rating")),
    };
    s.store
        .watch_review_rate(&user, &id, due, dismissed)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Review item not found"))
}
