use super::*;

// ── Errors ───────────────────────────────────────────────────────────────
//
// The daemon's half of the repo-wide fault standard (CLAUDE.md → Errors): the
// same `component`/`code` pair the cloud sends, so a webview showing a daemon
// failure and one showing a cloud failure reach the learner identically.
//
// `code` is derived from the status when nobody sets one, which is what let
// all 119 existing call sites join without being touched. `.at()` is how a
// handler says something more useful than the status.

#[derive(Debug, thiserror::Error)]
#[error("{status}: {message}")]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub component: Option<String>,
    pub code: Option<String>,
}

impl ApiError {
    pub(super) fn of(status: StatusCode, m: impl Into<String>) -> Self {
        Self {
            status,
            message: m.into(),
            component: None,
            code: None,
        }
    }
    pub(super) fn bad_request(m: impl Into<String>) -> Self {
        Self::of(StatusCode::BAD_REQUEST, m)
    }
    pub(super) fn not_found(m: impl Into<String>) -> Self {
        Self::of(StatusCode::NOT_FOUND, m)
    }
    pub(super) fn conflict(m: impl Into<String>) -> Self {
        Self::of(StatusCode::CONFLICT, m)
    }
    pub(super) fn internal(m: impl Into<String>) -> Self {
        Self::of(StatusCode::INTERNAL_SERVER_ERROR, m)
    }
    pub(super) fn upstream(m: impl Into<String>) -> Self {
        Self::of(StatusCode::BAD_GATEWAY, m)
    }

    /// Name the component and the code.
    #[allow(dead_code)]
    pub fn at(
        mut self,
        component: impl Into<String>,
        code: impl Into<String>,
    ) -> Self {
        self.component = Some(component.into());
        self.code = Some(code.into());
        self
    }

    /// Never anonymous: an explicit code, or one derived from the status.
    pub fn code_or_default(&self) -> &str {
        if let Some(c) = self.code.as_deref() {
            return c;
        }
        match self.status {
            StatusCode::BAD_REQUEST => "bad_request",
            StatusCode::UNAUTHORIZED => "unauthorized",
            StatusCode::FORBIDDEN => "forbidden",
            StatusCode::NOT_FOUND => "not_found",
            StatusCode::CONFLICT => "conflict",
            StatusCode::PAYLOAD_TOO_LARGE => "too_large",
            StatusCode::NOT_IMPLEMENTED => "not_configured",
            StatusCode::BAD_GATEWAY => "upstream_failed",
            StatusCode::SERVICE_UNAVAILABLE => "unavailable",
            _ if self.status.is_server_error() => "internal",
            _ => "request_failed",
        }
    }

    pub fn component_or_default(&self) -> &str {
        self.component.as_deref().unwrap_or("daemon")
    }

    /// `error` is unchanged, so a webview that has never heard of the other
    /// two behaves exactly as it did.
    pub fn body(&self) -> serde_json::Value {
        serde_json::json!({
            "error": self.message,
            "component": self.component_or_default(),
            "code": self.code_or_default(),
        })
    }

    /// The daemon's stderr line. It MAY name an episode — that is the
    /// documented difference between this pipe and product analytics.
    pub fn log_line(&self) -> String {
        format!(
            "savi: {}/{} [{}] {}",
            self.component_or_default(),
            self.code_or_default(),
            self.status.as_u16(),
            self.message
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // The one place every daemon error passes through on its way out. A
        // 4xx is the caller's mistake and would otherwise drown the rest, so
        // only our own failures are logged.
        if self.status.is_server_error() {
            eprintln!("{}", self.log_line());
        }
        let body = Json(self.body());
        (self.status, body).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        ApiError::internal(format!("store: {e}"))
            .at("daemon.store", "store_failed")
    }
}

impl From<youtube::YoutubeError> for ApiError {
    fn from(e: youtube::YoutubeError) -> Self {
        use youtube::YoutubeError as YE;
        let message = e.to_string();
        match e {
            // The caller can fix these by changing the request.
            YE::NotAYoutubeUrl(_)
            | YE::NoTrack { .. }
            | YE::AutoNotAllowed { .. }
            | YE::TranslatedRefused { .. } => ApiError::bad_request(message),
            // Our environment is wrong, not the request.
            YE::YtDlpNotFound | YE::Spawn(_) | YE::Io { .. } => {
                ApiError::internal(message)
            }
            // YouTube (via yt-dlp) failed or answered with something unusable.
            YE::YtDlp { .. } | YE::Metadata(_) | YE::MissingOutput { .. } => {
                ApiError::upstream(message)
            }
        }
    }
}

impl From<capture::CaptureError> for ApiError {
    fn from(e: capture::CaptureError) -> Self {
        use capture::CaptureError as CE;
        match e {
            CE::StaleGeneration | CE::ChunkModeRequired => {
                Self::conflict(e.to_string())
            }
            CE::UnknownSession => {
                ApiError::not_found("unknown capture session")
            }
            CE::WriterChanged => ApiError::conflict(e.to_string()),
            CE::NoSubtitles | CE::NoSegments | CE::RateOutOfRange(_) => {
                ApiError::bad_request(e.to_string())
            }
            CE::UnknownTake(_) => ApiError::not_found(e.to_string()),
            CE::NoEnabledTakes => ApiError::bad_request(e.to_string()),
            // Reaching the generic converter with this means a caller other
            // than post_capture_finish (which handles it as a transcript-only
            // fallback plus a warning) hit it — a lost recording is our
            // failure, not the request's.
            CE::Io(_)
            | CE::Ffmpeg { .. }
            | CE::Condense(_)
            | CE::Manifest(_)
            | CE::AllSegmentsLost { .. } => ApiError::internal(e.to_string()),
        }
    }
}
