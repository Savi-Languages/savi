//! Whole-line interests and curated expressions. Separate from proficiency:
//! neither saving a line nor revisiting it asserts knowledge of all its words.

mod actions;
mod history;
pub use history::{HistoryPrompt, LineCheck};
mod save;
mod targets;

use actions::SELECTED_REASON;
pub(crate) use actions::{action_already_applied, is_grade, records_knowledge};
pub use actions::{
    apply_action, check_admission, fold_actions, rate, word_action, Rate,
};
pub(crate) use save::capture_decision_keys;
pub use save::save;
use save::{timed_review_ids, untimed_target_id};
pub use targets::{add_targets, saved_targets, TargetSelection};
use targets::{target_parent, valid_text_timing};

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

pub(crate) enum ReviewSelection {
    Saved,
    Known,
}

impl ReviewSelection {
    pub(crate) fn includes(&self, item: &mut WatchItem, retired: bool) -> bool {
        match self {
            Self::Saved => !retired && is_saved(item),
            Self::Known => {
                if item.learning_kind != "vocabulary"
                    || item.feedback.as_deref() != Some("already_known")
                    || item.focus.trim().is_empty()
                {
                    return false;
                }
                if retired {
                    hide_retired_source(item);
                }
                true
            }
        }
    }
}

// A mark outlives its source and still blocks admission at another cue.
// Keep it correctable without returning a retired transcript or schedule.
// Only apply to the response copy, after folding or persisting actions.
pub(crate) fn hide_retired_source(item: &mut WatchItem) {
    item.episode_id.clear();
    item.show.clear();
    item.episode_title.clear();
    item.line_text.clear();
    item.context.clear();
    item.meaning.clear();
    item.reason.clear();
    item.line_start_ms = 0;
    item.line_end_ms = 0;
    item.text_timing = "untimed".into();
    item.bookmarked = Some(false);
    item.learning_point = None;
    item.schedule = None;
    item.admitted_at_ms = None;
    item.due_at_ms = 0;
    item.dismissed = true;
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
    /// All non-retired rows for the base language, before hiding Known
    /// points. Only the practice count should apply the knowledge filter.
    PersonalStats(&'a str),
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
            Self::PersonalStats(lang) => item
                .lang
                .split('-')
                .next()
                .is_some_and(|tag| tag.eq_ignore_ascii_case(lang)),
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
            Self::PersonalStats(_) => None,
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
    pub known: Option<bool>,
    pub previous: Option<String>,
}

pub async fn list(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    // A confirmed learning point is hidden from normal practice. Keep an
    // explicit way to correct the decision even without a bookmark.
    if query.known == Some(true) {
        let mut items = s.store.known_review_items(&user).await?;
        if query.saved == Some(true) {
            items.retain(is_saved);
        }
        return Ok(Json(serde_json::json!({"items": items})));
    }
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

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchAction {
    pub id: uuid::Uuid,
    pub item_id: String,
    pub action: String,
    pub at_ms: i64,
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

#[cfg(test)]
mod timing_tests;
