//! Durable, account-scoped preparation. Analysis cannot invent learner mastery.
//! Validated sense links may resolve existing confirmed evidence to dictionary
//! identities. Prepared targets are dictionary-bound; admission rechecks
//! authoritative coverage.

mod analysis;
mod knowledge;
mod worker;

pub use analysis::{
    analyze, candidates, output_schema, parse_selection, validate, Candidate,
};
pub(crate) use knowledge::word_evidence;
pub use knowledge::{
    admission, confirmed_item, covered_target, filter_known, is_covered,
    is_learning, item_for, known_record, legacy_point,
};
use worker::consent;
pub(crate) use worker::{daily_limit, worker_ready, worker_status};
pub use worker::{
    drain, reconcile_legacy, retry, retry_failed, tick, worker_health,
};

pub mod brainbase;
pub mod content;
pub mod ingestion;
pub(crate) mod projection;

use crate::{
    ai::{self, ChatMessage},
    auth::AuthUser,
    error::{ApiError, ApiResult},
    watch_review::{SaveItem, WatchItem},
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use savi_core::{analyzer::AnalyzerRegistry, event::now_ms};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashSet},
    sync::Arc,
};

pub const VERSION: &str = "ja-review-v2";

pub fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Point {
    pub id: String,
    pub term: String,
    pub meaning: String,
    pub forms: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Knowledge {
    pub id: String,
    pub forms: Vec<String>,
    pub meaning: String,
    pub source: String,
    #[serde(default)]
    pub points: Vec<String>,
}
/// Inference is deliberately separate from the learner's recorded knowledge.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Familiarity {
    LikelyFamiliar,
    #[default]
    Uncertain,
    LikelyUnfamiliar,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    #[serde(default)]
    pub familiarity: Familiarity,
    pub point: Point,
    pub quote: String,
    pub reason: String,
    pub covered_by: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Analysis {
    #[serde(default)]
    pub defer: bool,
    pub targets: Vec<Target>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub verified: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    #[serde(default)]
    pub provider_run: Option<brainbase::Run>,
    #[serde(default = "require_sync")]
    pub requires_transcript_sync: bool,
    pub id: String,
    pub user: String,
    pub line: SaveItem,
    pub interested: bool,
    pub status: String,
    pub attempts: i32,
    pub lease: String,
    pub available_at: i64,
    pub analysis: Option<Analysis>,
    pub error: Option<String>,
}

fn require_sync() -> bool {
    true
}

impl Job {
    // Only internal sources already saved in the cloud may use this path.
    fn stored(user: &str, line: SaveItem) -> Self {
        let mut j = Self::new(user, line, false);
        j.requires_transcript_sync = false;
        j
    }

    pub fn new(user: &str, mut line: SaveItem, interested: bool) -> Self {
        line.screenshot_data_url = None;
        let id = hash(
            &serde_json::to_string(&(
                VERSION,
                &line.lang,
                line.episode_id.replace(':', "_"),
                line.line_start_ms,
                line.line_end_ms,
                &line.line_text,
                &line.context,
            ))
            .unwrap(),
        );
        Self {
            provider_run: None,
            requires_transcript_sync: !interested,
            id,
            user: user.into(),
            line,
            interested,
            status: "queued".into(),
            attempts: 0,
            lease: String::new(),
            available_at: 0,
            analysis: None,
            error: None,
        }
    }
}

pub async fn enabled(s: &AppState, user: &str) -> anyhow::Result<bool> {
    Ok(s.store
        .settings(user)
        .await?
        .get("saviBackgroundReview")
        .is_some_and(|v| v.value == true))
}

// Imported cloud Reading documents already have their own upload consent;
// captured transcript staging additionally requires the transcript-sync opt-in.
pub async fn captured_upload_allowed(
    s: &AppState,
    user: &str,
) -> anyhow::Result<bool> {
    let settings = s.store.settings(user).await?;
    Ok(settings
        .get("saviBackgroundReview")
        .is_some_and(|row| row.value == true)
        && settings
            .get("transcriptSync")
            .is_some_and(|row| row.value["enabled"] == true))
}

fn valid_line(l: &SaveItem) -> bool {
    l.lang == "ja"
        && !l.episode_id.is_empty()
        && l.episode_id.len() <= 256
        && !l.line_text.trim().is_empty()
        && l.line_text.len() <= 4000
        && l.line_start_ms >= 0
        && ((l.text_timing == "untimed"
            && l.line_start_ms == 0
            && l.line_end_ms == 0)
            || (l.text_timing == "timed"
                && l.line_end_ms > l.line_start_ms
                && l.line_end_ms - l.line_start_ms <= 120000))
        && l.context.len() <= 4
        && l.context.iter().all(|v| v.len() <= 4000)
        && l.show.len() <= 512
        && l.episode_title.len() <= 512
}

pub async fn interest(
    s: Arc<AppState>,
    user: String,
    line: SaveItem,
) -> ApiResult<Json<Value>> {
    if !valid_line(&line) {
        return Err(ApiError::bad_request("Invalid subtitle line"));
    }
    // Resolving the committed cue and promoting interest share the source lock.
    let id = s.store.review_enqueue(Job::new(&user, line, true)).await?;
    let items = s.store.review_publish(&user, &id, now_ms()).await?;
    let current = s.store.review_job(&user, &id).await?;
    if current.as_ref().is_some_and(|j| j.status == "superseded") {
        return Ok(Json(json!({
        "decision":"skipped",
        "analysisId":id,
        "items":[],
        "reason":"source_changed"
        })));
    }
    Ok(Json(
        json!({"decision":if !items.is_empty(){"saved"}else if current.as_ref()
        .is_some_and(|j|j.status=="complete"){"skipped"}else{"pending"},
        "analysisId":id,"items":items}),
    ))
}

#[derive(Deserialize)]
pub struct Prepare {
    pub lines: Vec<SaveItem>,
    #[serde(default)]
    pub staged: bool,
}

pub async fn prepare(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<Prepare>,
) -> ApiResult<Json<Value>> {
    if !captured_upload_allowed(&s, &user).await? {
        return Err(ApiError::bad_request(
            "Background review and transcript sync must both be enabled",
        ));
    }
    if b.lines.len() > 100
        || b.lines.is_empty()
        || b.lines.iter().any(|l| !valid_line(l))
    {
        return Err(ApiError::bad_request(
            "Provide 1–100 valid Japanese subtitle lines",
        ));
    }
    let mut ids = vec![];
    for line in b.lines {
        let mut j = Job::new(&user, line, false);
        if b.staged {
            j.status = "staged".into();
        }
        ids.push(j.id.clone());
        s.store.review_enqueue(j).await?;
    }
    Ok(Json(json!({
    "analysisIds":ids,
    "status":if b.staged {"staged"} else {"queued"},
    "contentVersioning":1
    })))
}

pub async fn status(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let Some(j) = s.store.review_job(&user, &id).await? else {
        return Err(ApiError::new(
            axum::http::StatusCode::NOT_FOUND,
            "Analysis not found",
        ));
    };
    Ok(Json(json!({
    "id":j.id,
    "status":j.status,
    "reasonCode":j.error,
    "attempts":j.attempts
    })))
}

#[derive(Deserialize)]
pub struct Bootstrap {
    pub records: Vec<Knowledge>,
}

pub async fn bootstrap(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<Bootstrap>,
) -> ApiResult<Json<Value>> {
    if b.records.is_empty()
        || b.records.len() > 5000
        || b.records.iter().any(|r| {
            r.id.len() > 128
                || r.id.is_empty()
                || r.forms.is_empty()
                || r.forms.len() > 30
                || r.forms.iter().any(|f| f.is_empty() || f.len() > 512)
                || r.meaning.len() > 4000
                || !matches!(
                    r.source.as_str(),
                    "confirmed" | "established_prior_study"
                )
                || !r.points.is_empty()
        })
    {
        return Err(ApiError::bad_request(
            "Invalid one-time vocabulary baseline",
        ));
    }
    let imported = s.store.review_import(&user, b.records).await?;
    s.deck_cache.invalidate_knowledge(&user);
    Ok(Json(
        json!({"imported":imported,"source":"savi","oneTime":true}),
    ))
}

/// Small status DTO, intentionally excludes transcript, provider receipts and
/// analysis.
pub fn job_status(j: &Job) -> Value {
    json!({
        "id":j.id,
        "episodeId":j.line.episode_id,
        "status":j.status,
        "reasonCode":j.error,
        "interested":j.interested
    })
}

#[derive(Deserialize)]
pub struct VocabularyQuery {
    pub previous: Option<i64>,
}

/// Compact offline projection. No meanings, sentence text, Anki snapshots or
/// event history.
pub async fn vocabulary(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    axum::extract::Query(q): axum::extract::Query<VocabularyQuery>,
) -> ApiResult<Json<Value>> {
    let revision = s.store.review_revision(&user).await?;
    if q.previous == Some(revision) {
        return Ok(Json(json!({"revision":revision})));
    }
    let entries = projection::buckets(&s, &user, revision).await?;
    Ok(Json(json!({"revision":revision,"entries":*entries})))
}

#[cfg(test)]
mod scale_tests;
