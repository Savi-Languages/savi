//! Show-selector provider routes (SV-30): TMDB search/season metadata and
//! per-episode subtitle fetch/parse, over the in-memory store with fake
//! providers. The real Spanish analyzer does the lemmatization.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use savi_cloud::auth::Auth;
use savi_cloud::opensubs::{FakeOpenSubtitles, FakeOutcome, SubtitleProvider};
use savi_cloud::posters::{FakePosters, PosterMatch, PosterState};
use savi_cloud::shows::{
    EpisodeMeta, FakeShowMeta, MediaMetaState, MovieDetail, ShowDetail, ShowHit,
};
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use serde_json::json;
use std::sync::Arc;
use tower::ServiceExt;

#[path = "shows/catalog.rs"]
mod catalog;
#[path = "shows/fixtures.rs"]
mod fixtures;
#[path = "shows/media_compatibility.rs"]
mod media_compatibility;
#[path = "shows/subtitles.rs"]
mod subtitles;
#[path = "shows/uploads.rs"]
mod uploads;
