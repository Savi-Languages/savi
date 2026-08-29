//! `/v2/chat/sessions` — saved situation-practice scenes (SV-10).
//!
//! A scene is two things stored two ways: a small metadata row (title, goal,
//! word plan, outcome, timestamps) in Postgres, and the transcript itself as a
//! JSON object in object storage. That split is the point — the row is what a
//! resume list reads, and it stays small enough to list a hundred of; the
//! transcript is a few kilobytes nobody queries, and putting it in a column
//! would make every listing carry every conversation.
//!
//! ## Privacy posture
//!
//! Scene transcripts are text the learner deliberately produced, stored in the
//! cloud by design and disclosed before the first scene (`chatConsent`). They
//! are user-deletable, and deleting one removes the object as well as the row —
//! a row-only delete would leave the conversation sitting in a bucket, which
//! is exactly the failure a delete button exists to prevent.
//!
//! Every query is scoped by `user_id` taken from the verified JWT, never from
//! the body or the path. An unknown id and another user's id are both **404**,
//! deliberately indistinguishable: 403 would confirm that a scene exists.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use savi_core::event::now_ms;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::ChatSessionRow;
use crate::AppState;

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
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Where a scene's transcript lives.
///
/// **The id is part of a path, so it is validated before it gets here** — see
/// [`is_safe_key_segment`]. Interpolating an unchecked client string into this
/// is a cross-tenant write: `id = "../<other-user>/scene"` resolves out of the
/// caller's prefix and overwrites somebody else's transcript. The validation
/// is the fix; this assertion is the seatbelt, because a future caller that
/// forgets is the likely way it comes back.
fn object_key(user_id: &str, session_id: &str) -> Result<String, ApiError> {
    if !is_safe_key_segment(user_id) || !is_safe_key_segment(session_id) {
        return Err(ApiError::bad_request(
            "id must be 1–64 characters of letters, digits, '-' or '_'",
        ));
    }
    Ok(format!("chat/{user_id}/{session_id}.json"))
}

fn store(state: &AppState) -> Result<Arc<dyn crate::objects::ObjectStore>, ApiError> {
    state.objects.clone().ok_or_else(|| {
        ApiError::new(StatusCode::NOT_IMPLEMENTED, "scene storage is not configured on this deployment")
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
    list.split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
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

#[derive(Debug, Deserialize)]
pub struct SessionsQuery {
    pub lang: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    #[serde(flatten)]
    pub session: ChatSessionDto,
    /// `null` when the object is missing — a row can outlive its object, and
    /// saying "this scene has no transcript" beats a 500.
    pub transcript: Option<serde_json::Value>,
}

// ── Handlers ─────────────────────────────────────────────────────────────────

/// `POST /v2/chat/sessions` — create or replace one scene.
pub async fn post_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<SaveSessionBody>,
) -> ApiResult<Json<ChatSessionDto>> {
    let objects = store(&state)?;
    if body.lang.trim().is_empty() {
        return Err(ApiError::bad_request("lang is required"));
    }
    // Validated BEFORE anything is written, because it becomes a path segment.
    let key = object_key(&user, &body.id)?;

    let bytes = serde_json::to_vec(&body.transcript)
        .map_err(|e| ApiError::bad_request(format!("transcript is not serializable: {e}")))?;
    if bytes.len() > MAX_TRANSCRIPT_BYTES {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "transcript too large"));
    }

    // Object BEFORE row, deliberately. A row pointing at nothing is a scene
    // that lists but will not open; an object with no row is invisible and
    // harmless. Fail in the direction that leaves nothing broken on screen.
    let put_key = key.clone();
    tokio::task::spawn_blocking(move || objects.put(&put_key, bytes, "application/json"))
        .await
        .map_err(|e| ApiError::internal(format!("object task: {e}")))?
        .map_err(|e| ApiError::internal(format!("could not store the transcript: {e}")))?;

    let row = ChatSessionRow {
        id: body.id,
        lang: body.lang,
        title: body.title,
        goal: body.goal,
        target_lemmas: body.target_lemmas.join(","),
        covered_lemmas: body.covered_lemmas.join(","),
        turn_count: body.turn_count,
        outcome: body.outcome,
        object_key: key,
        started_at_ms: body.started_at_ms,
        ended_at_ms: body.ended_at_ms,
        updated_at_ms: now_ms(),
    };
    state.store.chat_session_put(&user, row.clone()).await?;
    Ok(Json(row.into()))
}

/// `GET /v2/chat/sessions[?lang=]` — metadata only, newest first.
pub async fn get_sessions(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<SessionsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let rows = state.store.chat_sessions(&user, q.lang.as_deref()).await?;
    let sessions: Vec<ChatSessionDto> = rows.into_iter().map(ChatSessionDto::from).collect();
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

/// `GET /v2/chat/sessions/{id}` — metadata plus the transcript, for resume.
pub async fn get_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<SessionDetail>> {
    let objects = store(&state)?;
    let row = state
        .store
        .chat_session(&user, &id)
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "no such scene"))?;

    let key = row.object_key.clone();
    let bytes = tokio::task::spawn_blocking(move || objects.get(&key))
        .await
        .map_err(|e| ApiError::internal(format!("object task: {e}")))?
        .map_err(|e| ApiError::internal(format!("could not read the transcript: {e}")))?;

    let transcript = bytes.and_then(|b| serde_json::from_slice(&b).ok());
    Ok(Json(SessionDetail { session: row.into(), transcript }))
}

/// `DELETE /v2/chat/sessions/{id}` — remove the row AND the transcript.
pub async fn delete_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let objects = store(&state)?;
    let Some(row) = state.store.chat_session(&user, &id).await? else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "no such scene"));
    };

    // Object first: if this fails, the row survives and the delete can be
    // retried. Dropping the row first would orphan the conversation in the
    // bucket with nothing left pointing at it — precisely what a delete button
    // is for.
    let key = row.object_key.clone();
    tokio::task::spawn_blocking(move || objects.delete(&key))
        .await
        .map_err(|e| ApiError::internal(format!("object task: {e}")))?
        .map_err(|e| ApiError::internal(format!("could not delete the transcript: {e}")))?;

    state.store.chat_session_delete(&user, &id).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
