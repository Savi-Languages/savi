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

use std::collections::HashMap;
use std::sync::Arc;

use axum::routing::{get, post};
use axum::Router;
use savi_core::analyzer::Analyzer;

use crate::auth::Auth;
use crate::store::Store;

pub struct AppState {
    pub store: Arc<dyn Store>,
    /// Per-language analyzers (Level-2 lemmatization), same registry shape as
    /// the daemon. Japanese is embedded; more are added per language.
    pub analyzers: HashMap<String, Arc<dyn Analyzer>>,
    pub auth: Auth,
}

impl AppState {
    /// The analyzers savi-core ships (Japanese embedded IPADIC).
    pub fn analyzers() -> anyhow::Result<HashMap<String, Arc<dyn Analyzer>>> {
        let mut analyzers: HashMap<String, Arc<dyn Analyzer>> = HashMap::new();
        let ja = savi_core::analyzer::JaAnalyzer::new()
            .map_err(|e| anyhow::anyhow!("load ja analyzer: {e}"))?;
        analyzers.insert("ja".into(), Arc::new(ja));
        Ok(analyzers)
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(routes::health))
        // Sync (daemon↔cloud): idempotent batch ingest + cursor pull.
        .route("/v1/events", post(routes::post_events).get(routes::get_events))
        // Read/write contract (Level-2): paths MIRROR the daemon's `/api/...`
        // so the shared UI's ApiClient hits either backend unchanged. More
        // endpoints (synthesis, word detail, stats) follow the same shape.
        .route("/api/words/{lang}/report", get(routes::get_words_report))
        .route("/api/words/mark-known", post(routes::post_mark_known))
        .with_state(state)
}
