//! Whole-line interests and curated expressions. Separate from proficiency:
//! neither saving a line nor revisiting it asserts knowledge of all its words.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bookmarked: Option<bool>,
    #[serde(default)]
    pub learning_point: Option<crate::review_pipeline::Point>,
    pub id: String,
    pub lang: String,
    pub episode_id: String,
    pub show: String,
    pub episode_title: String,
    pub line_start_ms: i64,
    pub line_end_ms: i64,
    pub line_text: String,
    #[serde(default = "timed")]
    pub text_timing: String,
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
pub(crate) fn is_saved(item: &WatchItem) -> bool {
    item.bookmarked.unwrap_or_else(|| {
        !item.dismissed
            && (item.kind == "bookmark"
                || matches!(item.state.as_str(), "bookmark" | "scheduled"))
    })
}
fn timed() -> String {
    "timed".into()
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bookmarked: Option<bool>,
    pub(crate) lang: String,
    pub(crate) episode_id: String,
    #[serde(default)]
    pub(crate) show: String,
    #[serde(default)]
    pub(crate) episode_title: String,
    pub(crate) line_start_ms: i64,
    pub(crate) line_end_ms: i64,
    pub(crate) line_text: String,
    #[serde(default = "timed")]
    pub(crate) text_timing: String,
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
    pub(crate) screenshot_data_url: Option<String>,
    #[serde(default)]
    pub(crate) context: Vec<String>,
}
#[derive(Clone, Copy)]
pub enum ReviewScope<'a> {
    Id(&'a str),
    Cue(&'a WatchItem),
    Capture(&'a SaveItem),
    Language(&'a str),
    Discoveries,
}

impl ReviewScope<'_> {
    pub(crate) fn matches(self, item: &WatchItem) -> bool {
        match self {
            Self::Id(id) => item.id == id,
            Self::Cue(cue) => {
                item.lang == cue.lang
                    && item.episode_id == cue.episode_id
                    && item.text_timing == cue.text_timing
                    && (if cue.text_timing == "untimed" {
                        item.line_text.trim() == cue.line_text.trim()
                    } else {
                        item.line_start_ms == cue.line_start_ms
                    })
            }
            Self::Capture(cue) => {
                item.kind != "bookmark"
                    && item.lang == cue.lang
                    && item.episode_id == cue.episode_id
                    && item.text_timing == "timed"
                    && item.line_start_ms == cue.line_start_ms
            }
            Self::Language(lang) => item.lang == lang,
            Self::Discoveries => item.kind == "discovery",
        }
    }

    #[cfg(feature = "postgres")]
    pub(crate) fn prefilter(self) -> (Option<String>, String) {
        let mut fields = serde_json::Map::new();
        let mut add = |name: &str, value: &str| {
            if !value.contains('\0') {
                fields.insert(name.into(), serde_json::json!(value));
            }
        };
        let id = match self {
            Self::Id(id) => Some(id.to_owned()),
            Self::Cue(cue) => {
                add("lang", &cue.lang);
                add("episodeId", &cue.episode_id);
                if cue.text_timing == "untimed" {
                    add("textTiming", "untimed");
                } else {
                    fields
                        .insert("lineStartMs".into(), cue.line_start_ms.into());
                }
                None
            }
            Self::Capture(cue) => {
                add("lang", &cue.lang);
                add("episodeId", &cue.episode_id);
                fields.insert("lineStartMs".into(), cue.line_start_ms.into());
                None
            }
            Self::Language(lang) => {
                add("lang", lang);
                None
            }
            Self::Discoveries => {
                add("kind", "discovery");
                None
            }
        };
        (id, serde_json::Value::Object(fields).to_string())
    }
}

#[derive(Deserialize, Default)]
pub struct ListQuery {
    pub saved: Option<bool>,
    pub previous: Option<String>,
}
pub async fn list(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if query.saved == Some(true) {
        let items = s.store.saved_review_items(&user).await?;
        return Ok(Json(serde_json::json!({"items": items})));
    }
    let settings = s.store.settings(&user).await?;
    let enabled = settings
        .get("saviSavePausedHovers")
        .is_some_and(|r| r.value == true);
    let knowledge = s.store.review_revision(&user).await?;
    // Read BEFORE loading items. A concurrent mutation makes the next poll miss
    // this revision instead of blessing stale data with a newer cursor.
    let revision = format!(
        "{}:{}",
        s.store.review_view_revision(&user).await?,
        knowledge
    );
    let now = savi_core::event::now_ms();
    let last_batch = s.store.review_worker_seen().await?;
    let worker_health = crate::review_pipeline::worker_status(last_batch, now);
    let worker_ready = crate::review_pipeline::worker_ready(last_batch, now);
    let mut response = serde_json::json!({
        "revision":revision,
        "workerHealth":worker_health,
        "workerReady":worker_ready,
        "knowledgeRevision":knowledge,
            "contentProgress":s.store.review_progress(&user).await?,
        "backgroundAnalysis":s.store.review_recent(&user).await?,
        "savePausedHovers":enabled
    });
    if query.previous.as_deref() != Some(revision.as_str()) {
        response["items"] =
            serde_json::json!(s.store.watch_review_list(&user).await?);
        response["aiDecisions"] = if settings
            .get("saviVocabularyBootstrapped")
            .is_some_and(|r| r.value == true)
        {
            serde_json::json!([])
        } else {
            serde_json::json!(s
                .store
                .watch_context_recent(&user)
                .await?
                .iter()
                .filter_map(
                    |v| serde_json::from_str::<serde_json::Value>(v).ok()
                )
                .collect::<Vec<_>>())
        };
    }
    Ok(Json(response))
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

pub(crate) fn capture_decision_keys(
    lang: &str,
    episode: &str,
    start_ms: i64,
    text: &str,
) -> [String; 2] {
    [
        format!("decision:{}", timed_id(lang, episode, start_ms, "")),
        format!("decision:{}", untimed_id(lang, episode, text, "")),
    ]
}

fn timed_id(lang: &str, episode: &str, at: i64, focus: &str) -> String {
    let key = serde_json::to_vec(&(lang, episode, at, focus)).unwrap();
    format!("{:x}", Sha256::digest(key))
}

fn untimed_id(lang: &str, episode: &str, text: &str, focus: &str) -> String {
    let key = serde_json::to_vec(&(
        "untimed",
        lang,
        episode,
        text.trim(),
        focus.trim(),
    ))
    .unwrap();
    format!("{:x}", Sha256::digest(key))
}

// Direct saves and selections from any parent represent the same untimed
// target. Older selections were keyed by parent ID. Reuse their stored ID
// so ratings and the existing immutable action history remain attached.
fn untimed_target_id(
    existing: &[WatchItem],
    kind: &str,
    lang: &str,
    episode: &str,
    text: &str,
    focus: &str,
) -> String {
    let text = text.trim();
    let focus = focus.trim();
    let canonical = untimed_id(lang, episode, text, focus);
    // Keep the assessment cache key stable. A hover's final focus can
    // differ from its input, so explicit targets use a separate namespace.
    if kind == "hover" {
        return canonical;
    }
    let bookmark = kind == "bookmark";
    existing
        .iter()
        .filter(|item| {
            let compatible = if bookmark {
                item.kind == "bookmark"
            } else {
                matches!(item.kind.as_str(), "learn" | "refresh")
            };
            compatible
                && item.text_timing == "untimed"
                && item.lang == lang
                && item.episode_id == episode
                && item.line_text.trim() == text
                && item.focus.trim() == focus
        })
        .min_by_key(|item| (item.id != canonical, item.created_at_ms, &item.id))
        .map(|item| item.id.clone())
        .unwrap_or_else(|| {
            let role = if bookmark { "bookmark" } else { "target" };
            let key =
                serde_json::to_vec(&("untimed", role, &canonical)).unwrap();
            format!("{:x}", Sha256::digest(key))
        })
}

// Legacy timed bookmarks retain their IDs. A new bookmark or a learning
// item colliding with a legacy bookmark uses its own namespace.
async fn timed_review_ids(
    store: &dyn crate::store::Store,
    user: &str,
    lang: &str,
    episode: &str,
    at: i64,
    focus: &str,
    kind: &str,
) -> ApiResult<(String, String)> {
    let legacy = timed_id(lang, episode, at, focus);
    let legacy_is_bookmark =
        store.watch_review_is_bookmark(user, &legacy).await?;
    if (kind == "bookmark") == legacy_is_bookmark {
        return Ok((legacy.clone(), legacy));
    }
    let namespace = match kind {
        "bookmark" | "hover" => kind,
        _ => "learn",
    };
    let key =
        serde_json::to_vec(&(lang, episode, at, namespace, focus)).unwrap();
    Ok((format!("{:x}", Sha256::digest(key)), legacy))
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
        || !valid_text_timing(&b.text_timing, b.line_start_ms, b.line_end_ms)
        || !matches!(
            b.kind.as_str(),
            "learn" | "refresh" | "hover" | "bookmark"
        )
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
    if b.text_timing == "untimed" && b.screenshot_data_url.is_some() {
        return Err(ApiError::bad_request(
            "Untimed text cannot attach a timed scene screenshot",
        ));
    }
    if b.kind == "hover" && b.lang == "ja" {
        if let Some(image) = &b.screenshot_data_url {
            if !valid_screenshot(image) {
                return Err(ApiError::bad_request(
                    "Invalid or oversized screenshot",
                ));
            }
            s.store
                .watch_context_put(
                    &user,
                    &screenshot_key(&b.lang, &b.episode_id, b.line_start_ms),
                    image,
                )
                .await?;
        }
        if crate::review_pipeline::enabled(&s, &user).await? {
            return crate::review_pipeline::interest(s, user, b).await;
        }
        if s.store.review_imported(&user).await? {
            // Pausing the new mode must not silently restore the old Anki
            // selector. The existing client outbox retains this hover until
            // processing resumes.
            return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE,
                "Savi vocabulary review is paused; enable background review to \
                     process hovers",
            ));
        }
    }
    if let Some(image) = &b.screenshot_data_url {
        if !valid_screenshot(image) {
            return Err(ApiError::bad_request(
                "Invalid or oversized screenshot",
            ));
        }
    }
    // Explicit study actions should reuse a matching learning target.
    // A separate Save still owns its bookmark and never schedules a card.
    if b.kind == "bookmark"
        && b.bookmarked == Some(false)
        && b.text_timing == "timed"
        && !b.focus.trim().is_empty()
    {
        let existing = s
            .store
            .watch_review_scoped(&user, ReviewScope::Capture(&b))
            .await?
            .into_iter()
            .filter(|item| {
                item.line_text == b.line_text
                    && item.line_end_ms == b.line_end_ms
                    && item.focus == b.focus
                    && item.learning_kind == "vocabulary"
                    && item.kind != "discovery"
            })
            .min_by_key(|item| {
                (
                    item.state != "scheduled",
                    item.created_at_ms,
                    item.id.clone(),
                )
            });
        if let Some(item) = existing {
            return Ok(Json(serde_json::to_value(item).unwrap()));
        }
    }
    let image_key = screenshot_key(&b.lang, &b.episode_id, b.line_start_ms);
    let screenshot = b.screenshot_data_url.take();
    let (id, legacy_id) = if b.text_timing == "untimed" {
        let existing = if b.kind == "hover" {
            Vec::new()
        } else {
            s.store
                .watch_review_untimed_candidates(&user, &b.lang, &b.episode_id)
                .await?
        };
        let id = untimed_target_id(
            &existing,
            &b.kind,
            &b.lang,
            &b.episode_id,
            &b.line_text,
            &b.focus,
        );
        (id.clone(), id)
    } else {
        let focus = if b.kind == "hover" {
            ""
        } else {
            b.focus.trim()
        };
        timed_review_ids(
            s.store.as_ref(),
            &user,
            &b.lang,
            &b.episode_id,
            b.line_start_ms,
            focus,
            &b.kind,
        )
        .await?
    };
    let now = savi_core::event::now_ms();
    let mut assessment = None;
    let _guard;
    if b.kind == "hover" {
        let lock = s
            .target_locks
            .builder_lock(&format!("watch-interest:{user}:{legacy_id}"));
        _guard = lock.lock_owned().await;
        let scope = if b.text_timing == "untimed" {
            // The assessed focus can differ from the input that owns the ID.
            ReviewScope::Id(&id)
        } else {
            ReviewScope::Capture(&b)
        };
        if let Some(existing) = s
            .store
            .watch_review_scoped(&user, scope)
            .await?
            .into_iter()
            .find(|item| item.kind != "bookmark")
        {
            if let Some(image) = &screenshot {
                s.store.watch_context_put(&user, &image_key, image).await?;
            }
            return Ok(Json(serde_json::to_value(existing).unwrap()));
        }
        // Only the item identity changes when a bookmark owns the old ID.
        let audit_key = format!("decision:{legacy_id}");
        if let Some(raw) = s.store.watch_context_get(&user, &audit_key).await? {
            if let Ok(old) =
                serde_json::from_str::<crate::watch_selection::Assessment>(&raw)
            {
                let projections =
                    crate::routes::projections(&s, &user, &b.lang).await?;
                let snapshot_raw = s
                    .store
                    .watch_context_get(&user, &format!("anki:{}", b.lang))
                    .await?;
                let snapshot = snapshot_raw.as_ref().and_then(|value| {
                    serde_json::from_str::<
                        crate::watch_selection::KnowledgeSnapshot,
                    >(value)
                    .ok()
                });
                let snapshot_valid =
                    snapshot_raw.is_none() || snapshot.is_some();
                let baseline =
                    crate::watch_selection::knowledge_baseline(&s, &user)
                        .await?;
                let saved = s
                    .store
                    .watch_review_scoped(&user, ReviewScope::Language(&b.lang))
                    .await?;
                let version = crate::watch_selection::evidence_version(
                    projections.folded_through_seq,
                    projections.folded_rows,
                    snapshot.as_ref(),
                    baseline,
                    &b.lang,
                    &saved,
                );
                let evidence_unchanged =
                    snapshot_valid && version == old.evidence_version;
                if evidence_unchanged
                    && old.status == "skipped"
                    && now - old.checked_at_ms < 86400000
                {
                    return Ok(Json(serde_json::json!({"decision":"skipped",
                            "reason":old.reason})));
                }
                if evidence_unchanged
                    && old.status == "pending"
                    && old.retry_at_ms > now
                {
                    return Err(ApiError::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "AI assessment pending; retry later",
                    ));
                }
            }
        }
        let checked =
            crate::watch_selection::assess(&s, &user, &id, &b).await?;
        if checked.status != "saved" {
            s.store
                .watch_context_put(
                    &user,
                    &audit_key,
                    &serde_json::to_string(&checked).unwrap(),
                )
                .await?;
            if checked.status == "skipped" {
                return Ok(Json(serde_json::json!({"decision":"skipped",
                        "reason":checked.reason})));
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
        bookmarked: b.bookmarked,
        learning_point: None,
        id,
        lang: b.lang,
        episode_id: b.episode_id,
        show: b.show,
        episode_title: b.episode_title,
        line_start_ms: b.line_start_ms,
        line_end_ms: b.line_end_ms,
        line_text: b.line_text,
        text_timing: b.text_timing,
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
    if let Some(image) = screenshot {
        s.store.watch_context_put(&user, &image_key, &image).await?;
    }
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
                &format!("decision:{legacy_id}"),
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

pub(crate) fn records_knowledge(
    item: &WatchItem,
    action: &WatchAction,
) -> bool {
    // Keep the rating on malformed legacy captures. Their NUL-bearing
    // keys cannot represent a word in PostgreSQL text or text[] columns.
    // Stripping the NUL would mark a different word as known.
    matches!(
        action.action.as_str(),
        "already_known" | "learn" | "undo_known"
    ) && item.learning_kind == "vocabulary"
        && !item.lang.contains('\0')
        && !item.focus.contains('\0')
        && item.learning_point.as_ref().is_none_or(|p| {
            !p.term.contains('\0')
                && !p.id.contains('\0')
                && p.forms.iter().all(|f| !f.contains('\0'))
        })
}

/// Explicit knowledge corrections also feed the shared word projection, with
/// the SAME durable action ID and timestamp. Store writes both atomically.
pub fn word_action(
    item: &WatchItem,
    action: &WatchAction,
) -> Option<savi_core::encounter::LearningAction> {
    if !records_knowledge(item, action) || item.focus.trim().is_empty() {
        return None;
    }
    let lemma = item
        .learning_point
        .as_ref()
        .map(|p| p.term.as_str())
        .unwrap_or(item.focus.trim());
    let mut event = match action.action.as_str() {
        "already_known" => savi_core::encounter::LearningAction::marked_known(
            &item.lang, lemma,
        ),
        "learn" | "undo_known" => {
            savi_core::encounter::LearningAction::flagged(
                &item.lang, lemma, None,
            )
        }
        _ => return None,
    };
    event.id = action.id.to_string();
    event.source = Some(format!("watch-review:{}", item.id));
    event.occurred_at_ms = action.at_ms;
    event.created_at_ms = action.at_ms;
    Some(event)
}
/// Immutable actions project over the original record. Archive is a visibility
/// flag so restore preserves both the admission state and retrieval schedule.
pub fn apply_action(
    item: &mut WatchItem,
    action: &WatchAction,
) -> Result<(), &'static str> {
    match action.action.as_str() {
        "save_bookmark" => item.bookmarked = Some(true),
        "remove_bookmark" => item.bookmarked = Some(false),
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
        "undo_known" => {
            if item.feedback.as_deref() != Some("already_known") {
                return Err("Only a known confirmation can be undone");
            }
            item.feedback = None;
            item.state = if item.admitted_at_ms.is_some() {
                "scheduled"
            } else {
                "candidate"
            }
            .into();
        }
        "learn" => {
            item.feedback = None;
            item.dismissed = false;
            item.state = "scheduled".into();
            item.due_at_ms = action.at_ms;
            item.admitted_at_ms = Some(action.at_ms);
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
        "episode_again" | "episode_hard" | "episode_good" | "episode_easy" => {
            if item.dismissed {
                return Err("Restore this item before reviewing it");
            }
            // The learner explicitly chose this episode and rated this item.
            // Automatic admissions retain their separate daily budget.
            if item.state != "scheduled" {
                item.state = "scheduled".into();
                item.admitted_at_ms = Some(action.at_ms);
            }
            item.feedback = None;
            let mut grade = action.clone();
            grade.action =
                action.action.strip_prefix("episode_").unwrap().into();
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
            let memory = savi_core::review::grade_sentence(
                item.schedule,
                grade,
                action.at_ms,
            );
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

const SELECTED_REASON: &str =
    "You selected this as another unfamiliar word or \
                               expression in the sentence.";

pub fn fold_actions(items: &mut [WatchItem], actions: &[WatchAction]) {
    // Older selections copied the source word's point. On reads and
    // retries the store keeps that original payload and replays its grades.
    // Preserve exact forms linked later by the vocabulary reconciler.
    for item in items.iter_mut() {
        if item.kind == "learn"
            && item.reason == SELECTED_REASON
            && item.learning_point.as_ref().is_some_and(|point| {
                let focus = item.focus.trim();
                point.term != focus && !point.forms.iter().any(|f| f == focus)
            })
        {
            item.learning_point = None;
        }
    }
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
    let discovery = items
        .iter()
        .any(|i| i.id == action.item_id && i.kind == "discovery");
    if action.action != "admit"
        && !(discovery
            && matches!(
                action.action.as_str(),
                "episode_good"
                    | "episode_again"
                    | "episode_hard"
                    | "episode_easy"
            ))
    {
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
                "This learning point is already in review. Keep this context \
                 as \
                     a bookmark.",
            );
        }
    }
    let start = action.at_ms.div_euclid(86_400_000) * 86_400_000;
    let admissions = actions
        .iter()
        .filter(|a| {
            (a.action == "admit"
                || (discovery
                    && matches!(
                        a.action.as_str(),
                        "episode_good"
                            | "episode_again"
                            | "episode_hard"
                            | "episode_easy"
                    )
                    && items.iter().any(|i| {
                        i.id == a.item_id && i.admitted_at_ms == Some(a.at_ms)
                    })))
                && a.at_ms >= start
                && a.at_ms < start + 86_400_000
                && items.iter().any(|i| {
                    i.id == a.item_id && (i.kind == "discovery") == discovery
                })
        })
        .count();
    // Discovery candidates cannot bypass their automatic allowance through an
    // episode grade. Existing scheduled reviews are handled above and are free.
    let limit = if discovery { 10 } else { daily_limit.min(20) };
    if admissions >= limit {
        return Err(if discovery {
            "Today's 10 extra discoveries are already admitted (resets at \
             00:00 \
                 UTC)."
        } else {
            "Daily hover admission limit reached. This moment remains saved \
             for \
                 later (resets at 00:00 UTC)."
        });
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
            | "episode_hard"
            | "episode_easy"
            | "episode_good"
            | "again"
            | "hard"
            | "good"
            | "easy"
            | "dismiss"
            | "restore"
            | "save_bookmark"
            | "remove_bookmark"
            | "bookmark"
            | "candidate"
            | "admit"
            | "learn"
            | "undo_known"
            | "listening"
            | "already_known"
            | "too_hard"
            | "interesting"
    ) {
        return Err(ApiError::bad_request("Unknown review action"));
    }
    if b.rating == "listening" {
        let source = target_parent(&s, &user, &id).await?;
        if source.text_timing == "untimed" {
            return Err(ApiError::bad_request(
                "Listening requires a timed source",
            ));
        }
        if source.learning_kind == "listening" {
            return Ok(Json(source));
        }
        let mut listening = source.clone();
        listening.bookmarked = Some(false);
        listening.id = format!("{}:listening", source.id);
        listening.state = "candidate".into();
        listening.learning_kind = "listening".into();
        listening.schedule = None;
        listening.admitted_at_ms = None;
        listening.dismissed = false;
        listening.due_at_ms = 8_000_000_000_000_000;
        listening.created_at_ms = savi_core::event::now_ms();
        listening.reason =
            "You understood the meaning but reported difficulty \
             hearing this line. Practice recognizing its sound."
                .into();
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
    let rating = b.rating.clone();
    let item = s
        .store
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
        .ok_or_else(|| {
            ApiError::new(StatusCode::NOT_FOUND, "Review item not found")
        })?;
    if matches!(rating.as_str(), "already_known" | "learn" | "undo_known") {
        s.deck_cache.invalidate_user(&user);
        s.deck_cache.invalidate_knowledge(&user);
    }
    Ok(Json(item))
}

// Images live separately from list/AI payloads. All targets at the same moment
// reuse the picture, while access remains scoped to the authenticated owner.
fn screenshot_key(lang: &str, episode: &str, at: i64) -> String {
    format!(
        "screenshot:{:x}",
        Sha256::digest(serde_json::to_vec(&(lang, episode, at)).unwrap())
    )
}
fn valid_screenshot(image: &str) -> bool {
    use base64::Engine;
    if image.len() > 240_000 {
        return false;
    }
    image
        .strip_prefix("data:image/jpeg;base64,")
        .and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok())
        .is_some_and(|b| {
            b.starts_with(&[0xff, 0xd8, 0xff]) && b.ends_with(&[0xff, 0xd9])
        })
}
pub async fn screenshot(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let item = target_parent(&s, &user, &id).await?;
    let image = if item.text_timing == "untimed" {
        None
    } else {
        s.store
            .watch_context_get(
                &user,
                &screenshot_key(
                    &item.lang,
                    &item.episode_id,
                    item.line_start_ms,
                ),
            )
            .await?
    };
    Ok(Json(
        serde_json::json!({"dataUrl":image.filter(|v|valid_screenshot(v))}),
    ))
}
#[derive(Deserialize)]
pub struct TargetSelection {
    targets: Vec<SelectedTarget>,
}
#[derive(Deserialize)]
struct SelectedTarget {
    quote: String,
    focus: String,
}
// The due shelf can omit siblings whose ratings moved their reviews forward.
pub async fn saved_targets(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let parent = target_parent(&s, &user, &id).await?;
    let items = s
        .store
        .watch_review_scoped(&user, ReviewScope::Cue(&parent))
        .await?;
    let focuses: std::collections::BTreeSet<_> = items
        .iter()
        .filter(|i| {
            i.id != parent.id
                && !i.dismissed
                && i.state != "candidate"
                && i.learning_kind != "listening"
                && !i.focus.trim().is_empty()
        })
        .map(|i| i.focus.trim())
        .collect();
    Ok(Json(serde_json::json!({"focuses":focuses})))
}

async fn target_parent(
    s: &AppState,
    user: &str,
    id: &str,
) -> ApiResult<WatchItem> {
    s.store
        .watch_review_scoped(user, ReviewScope::Id(id))
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| {
            ApiError::new(StatusCode::NOT_FOUND, "Review item not found")
        })
}

pub async fn add_targets(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<TargetSelection>,
) -> ApiResult<Json<serde_json::Value>> {
    let parent = target_parent(&s, &user, &id).await?;
    if body.targets.is_empty()
        || body.targets.len() > 8
        || body.targets.iter().any(|t| {
            t.quote.trim().is_empty()
                || t.focus.trim().is_empty()
                || t.focus.len() > 512
                || !parent.line_text.contains(t.quote.trim())
        })
    {
        return Err(ApiError::bad_request(
            "Select up to eight words or phrases from this subtitle",
        ));
    }
    let existing = if parent.text_timing == "untimed" {
        s.store
            .watch_review_scoped(&user, ReviewScope::Cue(&parent))
            .await?
    } else {
        Vec::new()
    };
    let mut items = Vec::new();
    for target in body.targets {
        let focus = target.focus.trim();
        let same_focus = focus == parent.focus.trim();
        if same_focus
            && parent.text_timing != "untimed"
            && parent.kind != "bookmark"
        {
            items.push(parent.clone());
            continue;
        }
        let mut child = parent.clone();
        child.bookmarked = Some(false);
        child.id = if parent.text_timing == "untimed" {
            untimed_target_id(
                &existing,
                "learn",
                &parent.lang,
                &parent.episode_id,
                &parent.line_text,
                focus,
            )
        } else {
            timed_review_ids(
                s.store.as_ref(),
                &user,
                &parent.lang,
                &parent.episode_id,
                parent.line_start_ms,
                focus,
                "learn",
            )
            .await?
            .0
        };
        // Two old parents may each have their own copy of this target.
        // Use the same schedule as a direct save, without flagging it again.
        if same_focus && matches!(parent.kind.as_str(), "learn" | "refresh") {
            if let Some(saved) = existing.iter().find(|i| i.id == child.id) {
                items.push(saved.clone());
                continue;
            }
        }
        child.focus = focus.into();
        // Known and undo prefer the point's lemma over the selected focus.
        if !same_focus || parent.kind == "bookmark" {
            child.learning_point = None;
        }
        child.meaning = String::new();
        child.reason = SELECTED_REASON.into();
        child.kind = "learn".into();
        child.state = "scheduled".into();
        child.feedback = None;
        child.schedule = None;
        child.dismissed = false;
        child.learning_kind = vocabulary();
        child.created_at_ms = savi_core::event::now_ms();
        child.due_at_ms = child.created_at_ms;
        child.admitted_at_ms = Some(child.created_at_ms);
        let saved = s.store.watch_review_save(&user, child).await?;
        // Explicit unfamiliarity is learning evidence; it is not an incorrect
        // recall grade. Stable ID makes partially completed batch retries safe.
        let mut action = savi_core::encounter::LearningAction::flagged(
            &saved.lang,
            &saved.focus,
            Some(format!("watch-review:{}", saved.id)),
        );
        let digest = Sha256::digest(format!("watch-selected:{}", saved.id));
        action.id = uuid::Uuid::from_slice(&digest[..16]).unwrap().to_string();
        action.occurred_at_ms = saved.created_at_ms;
        action.created_at_ms = saved.created_at_ms;
        crate::routes::ingest(
            &s,
            &user,
            savi_core::sync::EventBatch {
                actions: vec![action],
                ..Default::default()
            },
        )
        .await?;
        if !items.iter().any(|i: &WatchItem| i.id == saved.id) {
            items.push(saved);
        }
    }
    Ok(Json(serde_json::json!({"items":items})))
}

fn valid_text_timing(timing: &str, start: i64, end: i64) -> bool {
    match timing {
        "timed" => {
            start >= 0 && end > start && end.saturating_sub(start) <= 120000
        }
        "untimed" => start == 0 && end == 0,
        _ => false,
    }
}
#[cfg(test)]
mod timing_tests {
    use super::*;
    #[test]
    fn untimed_text_has_no_fabricated_span() {
        assert!(valid_text_timing("untimed", 0, 0));
        assert!(!valid_text_timing("untimed", 0, 1000));
        assert!(!valid_text_timing("timed", 0, 0));
        assert!(valid_text_timing("timed", 1000, 2500));
        assert!(!valid_text_timing("estimated", 0, 2000));
    }
}
