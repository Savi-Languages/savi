#[cfg(feature = "postgres")]
mod review_database;

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use std::sync::Arc;
use tower::ServiceExt;

#[path = "watch_review/admissions.rs"]
mod admissions;
#[path = "watch_review/anki_examples.rs"]
mod anki_examples;
#[path = "watch_review/baseline.rs"]
mod baseline;
#[path = "watch_review/bookmarks.rs"]
mod bookmarks;
#[path = "watch_review/conditional_reads.rs"]
mod conditional_reads;
#[path = "watch_review/consent.rs"]
mod consent;
#[path = "watch_review/discovery.rs"]
mod discovery;
#[path = "watch_review/evidence.rs"]
mod evidence;
#[path = "watch_review/fixtures.rs"]
mod fixtures;
#[path = "watch_review/history_sync.rs"]
mod history_sync;
#[path = "watch_review/hover.rs"]
mod hover;
#[path = "watch_review/learning_evidence.rs"]
mod learning_evidence;
#[path = "watch_review/learning_identity.rs"]
mod learning_identity;
#[path = "watch_review/legacy_identity.rs"]
mod legacy_identity;
#[cfg(feature = "postgres")]
#[path = "watch_review/legacy_schema.rs"]
mod legacy_schema;
#[cfg(feature = "postgres")]
#[path = "watch_review/postgres_shelf.rs"]
mod postgres_shelf;
#[cfg(feature = "postgres")]
#[path = "watch_review/postgres_state.rs"]
mod postgres_state;
#[path = "watch_review/screenshots.rs"]
mod screenshots;
#[path = "watch_review/shelf_contract.rs"]
mod shelf_contract;
#[path = "watch_review/subtitle_study.rs"]
mod subtitle_study;
#[path = "watch_review/untimed_hover.rs"]
mod untimed_hover;
#[path = "watch_review/untimed_identity.rs"]
mod untimed_identity;
