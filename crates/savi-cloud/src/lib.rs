//! Savi cloud: the all-Rust source-of-truth API.
//!
//! Responsibilities (CLAUDE.md restructure): store the append-only event log
//! (Postgres), serve event sync (`POST/GET /v1/events`), and compute Level-2
//! projections for thin web/mobile clients via savi-core — the SAME code the
//! daemon runs, so reports never diverge. Auth is Supabase-issued JWT
//! verification only (the cloud owns no sessions).

pub mod auth;
pub mod error;
pub mod routes;
pub mod store;

use std::sync::Arc;

use axum::routing::{get, post};
use axum::Router;
use savi_core::analyzer::AnalyzerRegistry;

use crate::auth::Auth;
use crate::store::Store;

pub struct AppState {
    pub store: Arc<dyn Store>,
    /// Per-language analyzers (Level-2 lemmatization), built lazily on first
    /// use so a non-Japanese user never loads the Japanese dictionary.
    pub analyzers: AnalyzerRegistry,
    pub auth: Auth,
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(routes::health))
        // Sync (daemon↔cloud): idempotent batch ingest + cursor pull.
        .route("/v1/events", post(routes::post_events).get(routes::get_events))
        // Read/write contract (Level-2): paths MIRROR the daemon's `/v1/...`
        // so the shared UI's ApiClient hits either backend unchanged. More
        // endpoints (synthesis, word detail, stats) follow the same shape.
        .route("/v1/words/{lang}/report", get(routes::get_words_report))
        .route("/v1/words/mark-known", post(routes::post_mark_known))
        .with_state(state)
}
