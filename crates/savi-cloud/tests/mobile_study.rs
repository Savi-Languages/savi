use axum::{body::Body, http::Request};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use std::sync::Arc;
use tower::ServiceExt;

#[path = "mobile_study/anki.rs"]
mod anki;
#[path = "mobile_study/annotation.rs"]
mod annotation;
#[path = "mobile_study/coverage.rs"]
mod coverage;
#[path = "mobile_study/dictionary.rs"]
mod dictionary;
#[path = "mobile_study/fixtures.rs"]
mod fixtures;
#[path = "mobile_study/transport.rs"]
mod transport;
