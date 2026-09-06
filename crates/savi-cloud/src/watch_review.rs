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
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveItem {
    pub(crate) lang: String,
    pub(crate) episode_id: String,
    #[serde(default)]
    pub(crate) show: String,
    #[serde(default)]
    pub(crate) episode_title: String,
    pub(crate) line_start_ms: i64,
    pub(crate) line_end_ms: i64,
    pub(crate) line_text: String,
    #[serde(default)]
    pub(crate) focus: String,
    #[serde(default)]
    pub(crate) meaning: String,
    #[serde(default)]
    pub(crate) reason: String,
    pub(crate) kind: String,
    #[serde(default)]
    pub(crate) dwell_ms: i64,
    #[serde(default)]
    pub(crate) context: Vec<String>,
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
        serde_json::json!({"items":s.store.watch_review_list(&user).await?,"savePausedHovers":enabled,"aiDecisions":s.store.watch_context_recent(&user).await?.iter().filter_map(|v|serde_json::from_str::<serde_json::Value>(v).ok()).collect::<Vec<_>>()}),
    ))
}
pub async fn save(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<SaveItem>,
) -> ApiResult<Json<serde_json::Value>> {
    // Finish and persist the assessment even if a browser timeout drops its
    // response future. A retry can then observe the completed decision.
    tokio::spawn(async move { save_inner(s, user, b).await })
        .await
        .map_err(|_| ApiError::internal("Review assessment worker failed"))?
}
async fn save_inner(
    s: Arc<AppState>,
    user: String,
    mut b: SaveItem,
) -> ApiResult<Json<serde_json::Value>> {
    if b.lang.is_empty()
        || b.lang.len() > 20
        || b.episode_id.is_empty()
        || b.episode_id.len() > 256
        || b.line_text.trim().is_empty()
        || b.line_text.len() > 16000
        || b.context.len() > 4
        || b.context.iter().any(|l| l.len() > 4000)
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
        if b.kind == "hover" {
            ""
        } else {
            b.focus.trim()
        },
    ))
    .unwrap();
    let id = format!("{:x}", Sha256::digest(key));
    let now = savi_core::event::now_ms();
    let mut assessment = None;
    let _guard;
    if b.kind == "hover" {
        let lock = s
            .target_locks
            .builder_lock(&format!("watch-interest:{user}:{id}"));
        _guard = lock.lock_owned().await;
        if let Some(existing) = s
            .store
            .watch_review_list(&user)
            .await?
            .into_iter()
            .find(|v| {
                v.lang == b.lang
                    && v.episode_id == b.episode_id
                    && v.line_start_ms == b.line_start_ms
            })
        {
            return Ok(Json(serde_json::to_value(existing).unwrap()));
        }
        let audit_key = format!("decision:{id}");
        if let Some(raw) = s.store.watch_context_get(&user, &audit_key).await? {
            if let Ok(old) = serde_json::from_str::<crate::watch_selection::Assessment>(&raw) {
                let projections = crate::routes::projections(&s, &user, &b.lang).await?;
                let snapshot = s
                    .store
                    .watch_context_get(&user, &format!("anki:{}", b.lang))
                    .await?
                    .and_then(|v| {
                        serde_json::from_str::<crate::watch_selection::KnowledgeSnapshot>(&v).ok()
                    });
                let version = format!(
                    "{}:{}:{}",
                    projections.folded_through_seq,
                    projections.folded_rows,
                    snapshot.map(|v| v.observed_at_ms).unwrap_or(0)
                );
                let evidence_unchanged = version == old.evidence_version;
                if evidence_unchanged
                    && old.status == "skipped"
                    && now - old.checked_at_ms < 86400000
                {
                    return Ok(Json(
                        serde_json::json!({"decision":"skipped","reason":old.reason}),
                    ));
                }
                if evidence_unchanged && old.status == "pending" && old.retry_at_ms > now {
                    return Err(ApiError::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "AI assessment pending; retry later",
                    ));
                }
            }
        }
        let checked = crate::watch_selection::assess(&s, &user, &id, &b).await?;
        if checked.status != "saved" {
            s.store
                .watch_context_put(&user, &audit_key, &serde_json::to_string(&checked).unwrap())
                .await?;
            if checked.status == "skipped" {
                return Ok(Json(
                    serde_json::json!({"decision":"skipped","reason":checked.reason}),
                ));
            }
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                checked.reason,
            ));
        }
        // Recheck consent after a potentially slow model call.
        if !s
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
        let pick = checked.pick.as_ref().unwrap();
        b.focus = pick.focus.clone();
        b.meaning = pick.meaning.clone();
        b.reason = format!("{} {}", pick.reason, pick.novelty)
            .trim()
            .to_string();
        assessment = Some(checked);
    }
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
    let saved = s.store.watch_review_save(&user, item).await?;
    if let Some(checked) = assessment {
        s.store
            .watch_context_put(
                &user,
                &format!("decision:{}", checked.id),
                &serde_json::to_string(&checked).unwrap(),
            )
            .await?;
    }
    Ok(Json(serde_json::to_value(saved).unwrap()))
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
