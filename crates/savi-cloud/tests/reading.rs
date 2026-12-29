use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

#[path = "reading/cache_refresh.rs"]
mod cache_refresh;
#[cfg(feature = "postgres")]
#[path = "reading/database_cutover.rs"]
mod database_cutover;
#[cfg(feature = "postgres")]
#[path = "reading/database_progress.rs"]
mod database_progress;
#[path = "reading/documents.rs"]
mod documents;
#[path = "reading/evidence.rs"]
mod evidence;
#[path = "reading/fixtures.rs"]
mod fixtures;
#[path = "reading/progress.rs"]
mod progress;
#[path = "reading/provenance.rs"]
mod provenance;
