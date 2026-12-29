//! `/v2/chat/sessions` — saved situation-practice scenes (SV-10).
//!
//! A scene is two things stored two ways: a small metadata row (title, goal,
//! word plan, outcome, timestamps) in Postgres, and the transcript itself as
//! JSON objects in object storage. That split is the point — the row is what a
//! resume list reads, and it stays small enough to list a hundred of; the
//! transcript is a few kilobytes nobody queries, and putting it in a column
//! would make every listing carry every conversation.
//!
//! ## Append, don't rewrite
//!
//! The transcript is stored as a HEAD object (the brief and its opening lines)
//! plus one object per turn. A save is then constant-size however long the
//! scene runs, where re-uploading the whole conversation every turn cost
//! O(turns²) bytes over a scene and put a growing request on the critical path
//! of a learner on a slow connection. It also means a failed save loses one
//! turn rather than the scene.
//!
//! The reassembly is the CLIENT's: this service returns the head and the parts
//! and never looks inside either. That is worth a little duplication — the
//! transcript's shape stays entirely the client's business, and a cloud that
//! cannot read a conversation cannot leak one it did not mean to.
//!
//! Rows written before this change point at a single object holding the whole
//! transcript and carry `part_count = 0`, so they read back through the same
//! path with no backfill.
//!
//! ## Privacy posture
//!
//! Scene transcripts are text the learner deliberately produced, stored in the
//! cloud by design and disclosed before the first scene (`chatConsent`). They
//! are user-deletable, and deleting one removes the objects and wipes the
//! row's text — a row-only delete would leave the conversation sitting in a
//! bucket, which is exactly the failure a delete button exists to prevent.
//!
//! What a delete leaves is a TOMBSTONE: the row, stripped of title, goal and
//! lemmas, with `deleted_at_ms` set. It is the marker every writer checks, so
//! a delete cannot race an append or a head write into orphaning an object
//! or resurrecting the scene; see [`delete_session`]. A write to a tombstone
//! is **410** `scene_deleted`, so a client knows not to recreate it. Reads
//! treat it as absent (404).
//!
//! Every query is scoped by `user_id` taken from the verified JWT, never from
//! the body or the path. An unknown id and another user's id are both **404**,
//! deliberately indistinguishable: 403 would confirm that a scene exists.

mod read;
mod write;

pub use read::{get_session, get_sessions};
pub use write::{delete_session, post_session, post_turn};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::{ChatSessionRow, ChatWrite};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use savi_core::event::now_ms;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// A transcript above this is refused. A long scene is a few tens of KB; a
/// megabyte is a bug or an abuse, and either way the answer is no.
pub const MAX_TRANSCRIPT_BYTES: usize = 1024 * 1024;

/// Characters allowed in an id that becomes part of an object path.
///
/// Both halves of the key are checked, not just the client-supplied one. The
/// user id comes from a verified JWT and is a UUID in practice, but "in
/// practice" is not what a path separator check should rest on.
fn is_safe_key_segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Where a scene's transcript lives.
///
/// **The id is part of a path, so it is validated before it gets here** — see
/// [`is_safe_key_segment`]. Interpolating an unchecked client string into this
/// is a cross-tenant write: `id = "../<other-user>/scene"` resolves out of the
/// caller's prefix and overwrites somebody else's transcript. The validation
/// is the fix; this assertion is the seatbelt, because a future caller that
/// forgets is the likely way it comes back.
fn scene_prefix(user_id: &str, session_id: &str) -> Result<String, ApiError> {
    if !is_safe_key_segment(user_id) || !is_safe_key_segment(session_id) {
        return Err(ApiError::bad_request(
            "id must be 1–64 characters of letters, digits, '-' or '_'",
        ));
    }
    Ok(format!("chat/{user_id}/{session_id}"))
}

/// The head object: the brief and the scene's opening lines.
fn head_key(user_id: &str, session_id: &str) -> Result<String, ApiError> {
    Ok(format!("{}/head.json", scene_prefix(user_id, session_id)?))
}

/// Where a scene saved before the transcript was split kept ALL of it.
///
/// Derived, like [`head_key`], never read from the row: `object_key` is a
/// column, and a column is only as trustworthy as whoever can write the table.
/// Read from the row, anyone with write access to it (the Data API, should
/// RLS ever be off) could point their own row at another user's object and
/// read or delete it through these handlers. A key built from the verified
/// user id cannot leave that user's prefix.
fn legacy_key(user_id: &str, session_id: &str) -> Result<String, ApiError> {
    Ok(format!("{}.json", scene_prefix(user_id, session_id)?))
}

/// One turn's object. `seq` is the turn index, so re-posting a turn replaces
/// it rather than duplicating it — the same idempotence the event log has.
fn part_key(
    user_id: &str,
    session_id: &str,
    seq: i32,
) -> Result<String, ApiError> {
    Ok(format!(
        "{}/t{seq}.json",
        scene_prefix(user_id, session_id)?
    ))
}

/// The disclosure version a learner must have accepted, as the client records
/// it in the `chatConsent` setting. A test holds `chatConsent.ts` to this.
pub const CHAT_CONSENT_VERSION: i64 = 3;

/// Refuse what scene practice discloses — storing a transcript, sending
/// speech to a provider — until the learner has accepted the disclosure.
///
/// It was enforced only in the UI, so any client that skipped the screen
/// (or an older build that predates a re-worded one) got both. 403, with a
/// code the client answers by showing the disclosure.
pub async fn require_consent(
    state: &AppState,
    user: &str,
) -> Result<(), ApiError> {
    let settings = state.store.settings(user).await?;
    let accepted = settings.get("chatConsent").is_some_and(|row| {
        row.value.get("version").and_then(|v| v.as_i64())
            == Some(CHAT_CONSENT_VERSION)
            && row
                .value
                .get("acceptedAtMs")
                .is_some_and(serde_json::Value::is_number)
    });
    if accepted {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "scene practice has not been accepted on this account",
        )
        .at("cloud.chat", "consent_required"))
    }
}

/// The answer for a scene the learner deleted.
///
/// 410, not 404, and the difference is the point. A client that gets 404 for
/// an append rewrites the head and tries again — the head may simply not have
/// landed yet — and against a deleted scene that retry is exactly how it came
/// back. 410 says the scene is gone on purpose, so nothing should recreate it.
fn gone() -> ApiError {
    ApiError::new(StatusCode::GONE, "this scene was deleted")
        .at("cloud.chat", "scene_deleted")
}

fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "no such scene")
}

/// Remove an object a refused write had just put.
///
/// Its row write lost to a DELETE, so nothing will ever read it. If this
/// fails the part is still counted on the tombstone, and a repeated DELETE
/// removes it; the 500 says so rather than reporting a clean refusal.
async fn remove_refused(
    objects: Arc<dyn crate::objects::ObjectStore>,
    key: String,
) -> Result<(), ApiError> {
    tokio::task::spawn_blocking(move || objects.delete(&key))
        .await
        .map_err(|e| ApiError::internal(format!("object task: {e}")))?
        .map_err(|e| {
            ApiError::internal(format!(
                "a write refused by a delete left its object behind: {e}"
            ))
            .at("cloud.chat", "scene_delete_incomplete")
        })
}

fn store(
    state: &AppState,
) -> Result<Arc<dyn crate::objects::ObjectStore>, ApiError> {
    state.objects.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "scene storage is not configured on this deployment",
        )
        .at("cloud.chat", "store_not_configured")
    })
}

// ── Wire types ───────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSessionDto {
    pub id: String,
    pub lang: String,
    pub title: String,
    pub goal: String,
    pub target_lemmas: Vec<String>,
    pub covered_lemmas: Vec<String>,
    pub turn_count: i32,
    pub outcome: Option<String>,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub updated_at_ms: i64,
}

fn split(list: &str) -> Vec<String> {
    list.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

impl From<ChatSessionRow> for ChatSessionDto {
    fn from(r: ChatSessionRow) -> Self {
        Self {
            id: r.id,
            lang: r.lang,
            title: r.title,
            goal: r.goal,
            target_lemmas: split(&r.target_lemmas),
            covered_lemmas: split(&r.covered_lemmas),
            turn_count: r.turn_count,
            outcome: r.outcome,
            started_at_ms: r.started_at_ms,
            ended_at_ms: r.ended_at_ms,
            updated_at_ms: r.updated_at_ms,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSessionBody {
    pub id: String,
    pub lang: String,
    pub title: String,
    pub goal: String,
    #[serde(default)]
    pub target_lemmas: Vec<String>,
    #[serde(default)]
    pub covered_lemmas: Vec<String>,
    #[serde(default)]
    pub turn_count: i32,
    #[serde(default)]
    pub outcome: Option<String>,
    pub started_at_ms: i64,
    #[serde(default)]
    pub ended_at_ms: Option<i64>,
    /// The scene itself — shape is the client's business, opaque here. Stored
    /// verbatim as an object; this service never reads inside it.
    pub transcript: serde_json::Value,
}

/// One appended turn.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendTurnBody {
    /// Turn index, from zero. Re-posting one replaces it.
    pub seq: i32,
    /// The turn itself — opaque here, exactly like the head.
    pub part: serde_json::Value,
    #[serde(default)]
    pub covered_lemmas: Vec<String>,
    #[serde(default)]
    pub turn_count: i32,
    #[serde(default)]
    pub outcome: Option<String>,
    #[serde(default)]
    pub ended_at_ms: Option<i64>,
}

/// A scene cannot have more turns than this. Well above the soft ceiling the
/// orchestrator is nudged with, and it exists so a client bug cannot write an
/// unbounded number of objects that only `part_count` knows how to delete.
pub const MAX_PARTS: i32 = 500;

#[derive(Debug, Deserialize)]
pub struct SessionsQuery {
    pub lang: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    #[serde(flatten)]
    pub session: ChatSessionDto,
    /// The head object: the brief and the scene's opening lines. `null` when
    /// it is missing — a row can outlive its object, and saying "this scene
    /// has no transcript" beats a 500.
    pub transcript: Option<serde_json::Value>,
    /// The turns, in order. A part that will not read comes back as `null` in
    /// place rather than shifting everything after it, so the client can tell
    /// "turn 3 is gone" from "the scene is three turns long".
    pub parts: Vec<Option<serde_json::Value>>,
}

// ── Handlers ─────────────────────────────────────────────────────────────────
