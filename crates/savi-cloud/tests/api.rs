//! End-to-end HTTP tests over the in-memory store (no Postgres). Proves the
//! cloud's sync + Level-2 projection + JWT auth, with the real Japanese
//! analyzer doing lemmatization server-side.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use std::sync::Arc;
use tower::ServiceExt;

#[path = "api/authentication.rs"]
mod authentication;
#[path = "api/distribution_cache.rs"]
mod distribution_cache;
#[path = "api/distribution_coverage.rs"]
mod distribution_coverage;
#[path = "api/distribution_gains.rs"]
mod distribution_gains;
#[path = "api/engagement.rs"]
mod engagement;
#[path = "api/fixtures.rs"]
mod fixtures;
#[path = "api/gloss.rs"]
mod gloss;
#[path = "api/gloss_concurrency.rs"]
mod gloss_concurrency;
#[path = "api/gloss_suppression.rs"]
mod gloss_suppression;
#[path = "api/heard.rs"]
mod heard;
#[path = "api/ingest.rs"]
mod ingest;
#[path = "api/offline_mix.rs"]
mod offline_mix;
#[path = "api/posters.rs"]
mod posters;
#[path = "api/practice.rs"]
mod practice;
#[path = "api/projection_concurrency.rs"]
mod projection_concurrency;
#[path = "api/projection_persistence.rs"]
mod projection_persistence;
#[path = "api/projection_updates.rs"]
mod projection_updates;
#[path = "api/review.rs"]
mod review;
#[path = "api/review_overview.rs"]
mod review_overview;
#[path = "api/word_list.rs"]
mod word_list;
