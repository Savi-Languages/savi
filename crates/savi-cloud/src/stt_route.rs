//! The HTTP side of `POST /v2/ai/transcribe` (SV-10).
//!
//! Split from `stt.rs` so that module never holds `AppState`: everything
//! that can reach a store lives here, and it touches the audio only to hand
//! it straight to `stt::transcribe_clip`. See `stt.rs` for the privacy
//! scoping this keeps structural.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::stt::{self, TranscribeQuery, TranscribeResponse, MAX_AUDIO_BYTES};
use crate::AppState;

/// `POST /v2/ai/transcribe` — raw audio bytes in, text out.
///
/// Raw body rather than multipart: the client has one Blob from
/// `MediaRecorder` and posts it directly, which keeps a `multipart` dependency
/// out of the crate and a FormData dance out of the client. The content type
/// rides on the header, where it already was. The route carries a body limit
/// of [`MAX_AUDIO_BYTES`]; without it axum's 2 MB default answered first, with
/// a plain-text 413 that carried no code.
///
/// The body is taken as a `Result` for the same reason. The limit rejects an
/// oversized clip inside the extractor, before this function runs, and axum's
/// own rejection is that plain-text 413 again — so the documented
/// `cloud.stt/too_large` fault was unreachable for exactly the request it
/// describes.
fn too_large() -> ApiError {
    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "audio clip too large")
        .at("cloud.stt", "too_large")
}

pub async fn transcribe(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<TranscribeQuery>,
    headers: axum::http::HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<TranscribeResponse>> {
    let body = body.map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            too_large()
        } else {
            ApiError::new(rejection.status(), rejection.body_text())
                .at("cloud.stt", "audio_unreadable")
        }
    })?;
    let stt = state.stt.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "speech-to-text is not configured on this deployment",
        )
        .at("cloud.stt", "stt_not_configured")
    })?;
    // Before anything is read off the clip: no consent, no provider call.
    crate::chat::require_consent(&state, &user).await?;
    if body.is_empty() {
        return Err(ApiError::bad_request("audio body must not be empty"));
    }
    // Unreachable through the router, whose limit is the same number; kept so
    // the handler states its own contract rather than borrowing the layer's.
    if body.len() > MAX_AUDIO_BYTES {
        return Err(too_large());
    }
    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/webm")
        .to_string();
    // The user's own keys, read here — this module may reach the store. What
    // crosses into `stt` is a provider list, never the state.
    let user_ai = crate::ai::user_ai(&state, &user).await;

    let out = tokio::task::spawn_blocking(move || {
        stt::transcribe_clip(
            &stt,
            &user_ai,
            &body,
            &content_type,
            q.lang.as_deref(),
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("stt task: {e}")))?;

    out.map(Json).map_err(|failure| {
        if failure.attempts.is_empty() {
            return ApiError::new(
                StatusCode::BAD_GATEWAY,
                "no speech provider is configured",
            )
            .at("cloud.stt", "stt_not_configured");
        }
        // The cause, classified like the chat chain's; every provider's own
        // words in the message for the log line.
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!("speech-to-text failed: {}", failure.summary()),
        )
        .at("cloud.stt", failure.cause_code())
    })
}
