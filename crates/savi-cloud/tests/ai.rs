//! HTTP tests for the AI proxy (`POST /v2/ai/chat`, `POST /v2/ai/translate`)
//! over the in-memory store + a `FakeLlm` transport (no network): auth, the
//! unconfigured 501, provider fallback, the 502 when all fail, and the
//! DeepL→LLM translation fallback — plus SV-10's bring-your-own-key: a user's
//! own provider credentials are tried BEFORE savi's on every AI path.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use savi_cloud::ai::{AiState, ChatProvider, FakeLlm};
use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use std::sync::Arc;
use tower::ServiceExt;

#[path = "ai/chat_contract.rs"]
mod chat_contract;
#[path = "ai/failures.rs"]
mod failures;
#[path = "ai/fixtures.rs"]
mod fixtures;
#[path = "ai/provider_keys.rs"]
mod provider_keys;
#[path = "ai/research.rs"]
mod research;
#[path = "ai/translation.rs"]
mod translation;
