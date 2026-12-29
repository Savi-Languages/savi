//! `POST /v2/shows/simulate` + simulations CRUD (SV-30), over the in-memory
//! store. Deck state is seeded through the real event-ingest route, so these
//! are end-to-end: events → fold → simulation → persisted watchlist row.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use savi_cloud::auth::Auth;
use savi_cloud::opensubs::{FakeOpenSubtitles, SubtitleProvider};
use savi_cloud::shows::{FakeShowMeta, MediaMetaState};
use savi_cloud::store::{InMemoryStore, ShowSimulationRow, SimGainRow, Store};
use savi_cloud::{build_router, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use serde_json::json;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

#[path = "simulate/corpus.rs"]
mod corpus;
#[path = "simulate/fixtures.rs"]
mod fixtures;
#[path = "simulate/frequency.rs"]
mod frequency;
#[path = "simulate/media.rs"]
mod media;
#[path = "simulate/watchlist.rs"]
mod watchlist;
