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
    #[serde(default = "scheduled")]
    pub state: String,
    #[serde(default)]
    pub context: Vec<String>,
    #[serde(default = "vocabulary")]
    pub learning_kind: String,
    #[serde(default)]
    pub schedule: Option<savi_core::review::PairState>,
    #[serde(default)]
    pub admitted_at_ms: Option<i64>,
    #[serde(default)]
    pub feedback: Option<String>,
}
fn scheduled() -> String {
    "scheduled".into()
}
fn vocabulary() -> String {
    "vocabulary".into()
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
        || !matches!(b.kind.as_str(), "learn" | "refresh" | "hover" | "bookmark")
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
                let snapshot_raw = s
                    .store
                    .watch_context_get(&user, &format!("anki:{}", b.lang))
                    .await?;
                let snapshot = snapshot_raw.as_ref().and_then(|value| {
                    serde_json::from_str::<crate::watch_selection::KnowledgeSnapshot>(value).ok()
                });
                let snapshot_valid = snapshot_raw.is_none() || snapshot.is_some();
                let baseline = crate::watch_selection::knowledge_baseline(&s, &user).await?;
                let saved = s.store.watch_review_list(&user).await?;
                let version = crate::watch_selection::evidence_version(
                    projections.folded_through_seq,
                    projections.folded_rows,
                    snapshot.as_ref(),
                    baseline,
                    &b.lang,
                    &saved,
                );
                let evidence_unchanged = snapshot_valid && version == old.evidence_version;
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
    let state = if b.kind == "hover" {
        "candidate"
    } else if b.kind == "bookmark" {
        "bookmark"
    } else {
        "scheduled"
    };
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
        due_at_ms: if state == "scheduled" {
            now
        } else {
            8_000_000_000_000_000
        },
        dismissed: false,
        state: state.into(),
        context: b.context,
        learning_kind: vocabulary(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
    };
    let mut saved = s.store.watch_review_save(&user, item).await?;
    if saved.state == "candidate" && !saved.dismissed {
        let settings = s.store.settings(&user).await?;
        if settings
            .get("saviAutoAdmit")
            .is_some_and(|r| r.value == true)
        {
            let limit = settings
                .get("saviDailyAdmissions")
                .and_then(|r| r.value.as_u64())
                .unwrap_or(3)
                .min(20) as usize;
            // A full queue is not a failed save: preserve the candidate.
            if let Ok(Some(admitted)) = s
                .store
                .watch_review_action(
                    &user,
                    WatchAction {
                        id: uuid::Uuid::new_v4(),
                        item_id: saved.id.clone(),
                        action: "admit".into(),
                        at_ms: now,
                    },
                    limit,
                )
                .await
            {
                saved = admitted;
            }
        }
    }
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
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchAction {
    pub id: uuid::Uuid,
    pub item_id: String,
    pub action: String,
    pub at_ms: i64,
}

/// Immutable actions project over the original record. Archive is a visibility
/// flag so restore preserves both the admission state and retrieval schedule.
pub fn apply_action(item: &mut WatchItem, action: &WatchAction) -> Result<(), &'static str> {
    match action.action.as_str() {
        "dismiss" => item.dismissed = true,
        "restore" => item.dismissed = false,
        "already_known" | "too_hard" | "interesting" => {
            item.feedback = Some(action.action.clone());
            item.state = if action.action == "too_hard" {
                "candidate"
            } else {
                "bookmark"
            }
            .into();
            item.dismissed = false;
        }
        "bookmark" | "candidate" => {
            item.state = action.action.clone();
            item.dismissed = false;
        }
        "admit" => {
            if item.state != "scheduled" {
                item.state = "scheduled".into();
                item.due_at_ms = action.at_ms;
                item.admitted_at_ms = Some(action.at_ms);
            }
            item.dismissed = false;
        }
        "listening" => {
            // Explicit learner feedback, never guessed from hover duration.
            item.learning_kind = "listening".into();
            if item.state != "scheduled" {
                item.state = "candidate".into();
            }
        }
        "episode_again" | "episode_good" => {
            if item.dismissed { return Err("Restore this item before reviewing it"); }
            // The learner explicitly chose this episode and rated this item.
            // Automatic admissions retain their separate daily budget.
            if item.state != "scheduled" {
                item.state = "scheduled".into();
                item.admitted_at_ms = Some(action.at_ms);
            }
            item.feedback = None;
            let mut grade = action.clone();
            grade.action = action.action.strip_prefix("episode_").unwrap().into();
            apply_action(item, &grade)?;
        }
        "again" | "hard" | "good" | "easy" => {
            if item.state != "scheduled" || item.dismissed {
                return Err("Admit this item before grading it");
            }
            let grade = match action.action.as_str() {
                "again" => 1,
                "hard" => 2,
                "good" => 3,
                _ => 4,
            };
            let memory = savi_core::review::grade_sentence(item.schedule, grade, action.at_ms);
            item.due_at_ms = if grade == 1 {
                action.at_ms + 600_000
            } else {
                savi_core::review::due_at_ms(&memory)
            };
            item.schedule = Some(memory);
        }
        _ => return Err("Unknown review action"),
    }
    Ok(())
}

pub fn fold_actions(items: &mut [WatchItem], actions: &[WatchAction]) {
    for action in actions {
        if let Some(item) = items.iter_mut().find(|i| i.id == action.item_id) {
            let _ = apply_action(item, action);
        }
    }
}

pub fn check_admission(
    items: &[WatchItem],
    actions: &[WatchAction],
    action: &WatchAction,
    daily_limit: usize,
) -> Result<(), &'static str> {
    if action.action != "admit" {
        return Ok(());
    }
    if items
        .iter()
        .any(|i| i.id == action.item_id && i.state == "scheduled")
    {
        return Ok(());
    }
    if let Some(candidate) = items.iter().find(|i| i.id == action.item_id) {
        let focus: String = candidate
            .focus
            .split_whitespace()
            .collect::<String>()
            .to_lowercase();
        if !focus.is_empty()
            && items.iter().any(|other| {
                other.id != candidate.id
                    && !other.dismissed
                    && other.state == "scheduled"
                    && other.lang == candidate.lang
                    && other.learning_kind == candidate.learning_kind
                    && other
                        .focus
                        .split_whitespace()
                        .collect::<String>()
                        .to_lowercase()
                        == focus
                    && other.meaning.trim() == candidate.meaning.trim()
            })
        {
            return Err(
                "This learning point is already in review. Keep this context as a bookmark.",
            );
        }
    }
    let start = action.at_ms.div_euclid(86_400_000) * 86_400_000;
    let admissions = actions
        .iter()
        .filter(|a| a.action == "admit" && a.at_ms >= start)
        .count();
    let due = items
        .iter()
        .filter(|i| i.state == "scheduled" && !i.dismissed && i.due_at_ms <= action.at_ms)
        .count();
    if admissions >= daily_limit {
        return Err("Daily admission limit reached. This moment remains saved for later (budget resets at 00:00 UTC).");
    }
    if due >= 20 {
        return Err("Review some of your 20 due moments before adding more.");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rate {
    rating: String,
    #[serde(default = "uuid::Uuid::new_v4")]
    action_id: uuid::Uuid,
}
pub async fn rate(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<Rate>,
) -> ApiResult<Json<WatchItem>> {
    if !matches!(
        b.rating.as_str(),
        "episode_again"
            | "episode_good"
            | "again"
            | "hard"
            | "good"
            | "easy"
            | "dismiss"
            | "restore"
            | "bookmark"
            | "candidate"
            | "admit"
            | "listening"
            | "already_known"
            | "too_hard"
            | "interesting"
    ) {
        return Err(ApiError::bad_request("Unknown review action"));
    }
    if b.rating == "listening" {
        let source = s
            .store
            .watch_review_list(&user)
            .await?
            .into_iter()
            .find(|i| i.id == id)
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Review item not found"))?;
        if source.learning_kind == "listening" {
            return Ok(Json(source));
        }
        let mut listening = source.clone();
        listening.id = format!("{}:listening", source.id);
        listening.state = "candidate".into();
        listening.learning_kind = "listening".into();
        listening.schedule = None;
        listening.admitted_at_ms = None;
        listening.dismissed = false;
        listening.due_at_ms = 8_000_000_000_000_000;
        listening.created_at_ms = savi_core::event::now_ms();
        listening.reason = "You understood the meaning but reported difficulty hearing this line. Practice recognizing its sound.".into();
        return Ok(Json(s.store.watch_review_save(&user, listening).await?));
    }
    let limit = s
        .store
        .settings(&user)
        .await?
        .get("saviDailyAdmissions")
        .and_then(|r| r.value.as_u64())
        .unwrap_or(3)
        .min(20) as usize;
    s.store
        .watch_review_action(
            &user,
            WatchAction {
                id: b.action_id,
                item_id: id,
                action: b.rating,
                at_ms: savi_core::event::now_ms(),
            },
            limit,
        )
        .await
        .map_err(|e| ApiError::new(StatusCode::CONFLICT, e.to_string()))?
        .map(Json)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Review item not found"))
}
