//! `/v2/chat/sessions` over the in-memory store + `InMemoryObjectStore`
//! (SV-10): the round trip, user isolation, and the promises a delete button
//! has to keep.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use savi_cloud::auth::Auth;
use savi_cloud::objects::{InMemoryObjectStore, ObjectStore};
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use serde_json::json;
use std::sync::Arc;
use tower::ServiceExt;

#[path = "chat/consent.rs"]
mod consent;
#[path = "chat/deletion_races.rs"]
mod deletion_races;
#[path = "chat/fixtures.rs"]
mod fixtures;
#[path = "chat/legacy.rs"]
mod legacy;
#[path = "chat/objects.rs"]
mod objects;
#[path = "chat/sessions.rs"]
mod sessions;
#[path = "chat/turns.rs"]
mod turns;
#[path = "chat/validation.rs"]
mod validation;
