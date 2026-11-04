//! A small JSON error type shared by every handler.
//!
//! The server half of the repo-wide fault standard (CLAUDE.md → Errors). Every
//! error carries a `component` and a `code` so the client can name what broke
//! without parsing a sentence, and every error logs itself on the way out.
//!
//! `code` is derived from the status when nobody sets one, which is what let
//! ~200 existing call sites join the standard without being touched: an
//! uncoded `ApiError::internal(...)` still reaches the UI as
//! `cloud/internal`. `.at(component, code)` is how a handler says something
//! more useful than the status.
//!
//! **The message may carry detail.** This is our own stderr — Cloud Logging in
//! production, the terminal in dev — not a third party's pipe. That is exactly
//! the distinction hard constraint #2 draws: the analytics pipe gets codes and
//! numbers, our logs get what an operator needs to fix the thing.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::logging::Severity;

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    /// Where it happened, dotted. Defaults to `cloud`.
    pub component: Option<String>,
    /// What happened. Defaults to a name derived from the status.
    pub code: Option<String>,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            component: None,
            code: None,
        }
    }

    /// Name the component and the code. The pair a client shows, and the pair
    /// to search the codebase for.
    pub fn at(
        mut self,
        component: impl Into<String>,
        code: impl Into<String>,
    ) -> Self {
        self.component = Some(component.into());
        self.code = Some(code.into());
        self
    }

    /// The code a client will see — explicit, or derived from the status so
    /// that no error is ever anonymous.
    pub fn code_or_default(&self) -> &str {
        if let Some(c) = self.code.as_deref() {
            return c;
        }
        match self.status {
            StatusCode::BAD_REQUEST => "bad_request",
            StatusCode::UNAUTHORIZED => "unauthorized",
            StatusCode::FORBIDDEN => "forbidden",
            StatusCode::NOT_FOUND => "not_found",
            StatusCode::PAYLOAD_TOO_LARGE => "too_large",
            StatusCode::TOO_MANY_REQUESTS => "rate_limited",
            StatusCode::NOT_IMPLEMENTED => "not_configured",
            StatusCode::BAD_GATEWAY => "upstream_failed",
            StatusCode::SERVICE_UNAVAILABLE => "unavailable",
            _ if self.status.is_server_error() => "internal",
            _ => "request_failed",
        }
    }

    pub fn component_or_default(&self) -> &str {
        self.component.as_deref().unwrap_or("cloud")
    }

    /// The JSON a client receives. `error` is unchanged, so a client that has
    /// never heard of `code` behaves exactly as it did.
    pub fn body(&self) -> serde_json::Value {
        serde_json::json!({
            "error": self.message,
            "component": self.component_or_default(),
            "code": self.code_or_default(),
        })
    }

    /// One line for Cloud Logging.
    pub fn log_message(&self) -> String {
        format!(
            "{}/{} [{}] {}",
            self.component_or_default(),
            self.code_or_default(),
            self.status.as_u16(),
            self.message
        )
    }

    /// A 4xx is the caller's mistake, not ours — logged, but at a level that
    /// does not bury the real failures.
    pub fn severity(&self) -> Severity {
        if self.status.is_server_error() {
            if self.status == StatusCode::BAD_GATEWAY
                || self.status == StatusCode::SERVICE_UNAVAILABLE
            {
                Severity::Warning
            } else {
                Severity::Error
            }
        } else {
            Severity::Info
        }
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, message)
    }
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    /// A route whose backing credential/provider isn't configured on this
    /// deployment. Distinct from 500: nothing is broken, the feature is simply
    /// off, and clients are expected to degrade rather than retry.
    pub fn not_implemented(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_IMPLEMENTED, message)
    }
    /// A third-party upstream failed or misbehaved. Distinct from 500 (our
    /// bug) — the client may retry.
    pub fn bad_gateway(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_GATEWAY, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // Logged HERE, which is the one place every error in the crate passes
        // through on its way to a client — the server-side equivalent of
        // reporting at construction, and for the same reason: a rule that
        // depends on each handler remembering is not a rule.
        crate::savi_log!(self.severity(), "{}", self.log_message());
        (self.status, Json(self.body())).into_response()
    }
}

/// Anything internal that bubbles up becomes a 500 with its message.
impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        ApiError::internal(e.to_string())
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_error_carries_a_code_even_when_nobody_set_one() {
        // The retrofit rule: ~200 existing call sites keep working unchanged
        // and still produce a usable code, derived from the status. An error
        // without a code would be one the UI cannot name.
        assert_eq!(ApiError::bad_request("x").code_or_default(), "bad_request");
        assert_eq!(
            ApiError::unauthorized("x").code_or_default(),
            "unauthorized"
        );
        assert_eq!(ApiError::internal("x").code_or_default(), "internal");
        assert_eq!(
            ApiError::not_implemented("x").code_or_default(),
            "not_configured"
        );
        assert_eq!(
            ApiError::bad_gateway("x").code_or_default(),
            "upstream_failed"
        );
        assert_eq!(
            ApiError::new(StatusCode::NOT_FOUND, "x").code_or_default(),
            "not_found"
        );
    }

    #[test]
    fn an_explicit_component_and_code_reach_the_body() {
        let e = ApiError::bad_gateway("no model available")
            .at("cloud.ai", "ai_chain_failed");
        let body = e.body();
        assert_eq!(body["error"], "no model available");
        assert_eq!(body["component"], "cloud.ai");
        assert_eq!(body["code"], "ai_chain_failed");
    }

    #[test]
    fn the_body_still_names_the_component_when_only_a_status_was_given() {
        let body = ApiError::internal("disk on fire").body();
        assert_eq!(body["code"], "internal");
        assert_eq!(body["component"], "cloud");
        // `error` keeps the exact message older clients already parse.
        assert_eq!(body["error"], "disk on fire");
    }

    #[test]
    fn the_log_line_names_the_component_the_code_and_the_message() {
        // The cloud's own stderr MAY carry detail — it is our log, not a third
        // party's. That is the whole difference from the analytics pipe.
        let e = ApiError::bad_gateway("anthropic: 529 overloaded")
            .at("cloud.ai", "ai_chain_failed");
        let line = e.log_message();
        assert!(line.contains("cloud.ai/ai_chain_failed"), "{line}");
        assert!(line.contains("529 overloaded"), "{line}");
        assert!(line.contains("502"), "{line}");
    }

    #[test]
    fn a_client_mistake_is_not_logged_as_our_failure() {
        // 4xx is the caller's problem and would otherwise drown the real
        // errors in Cloud Logging.
        assert_eq!(
            ApiError::bad_request("x").severity(),
            crate::logging::Severity::Info
        );
        assert_eq!(
            ApiError::internal("x").severity(),
            crate::logging::Severity::Error
        );
        assert_eq!(
            ApiError::bad_gateway("x").severity(),
            crate::logging::Severity::Warning
        );
    }
}
