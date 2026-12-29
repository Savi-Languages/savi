//! Show-selector metadata + subtitle routes (SV-30).
//!
//! TMDB supplies show identity, genres, ratings, and per-episode runtimes —
//! the show-database key the issue allows ("IMDB requires contacting IMDB, so
//! we don't"). Same env token as posters (`TMDB_READ_TOKEN`) behind its own
//! holder: `PosterState`'s trait answers a different question (one
//! title-search match for a cache) and reusing it would contort both.
//!
//! The subtitle routes are the client-driven staging pipeline: the UI calls
//! `POST /v2/shows/episode-subtitles` once per episode (real progress bar),
//! holds the processed per-episode payloads, and finally posts them all to
//! `POST /v2/shows/simulate`. Nothing is persisted here — no subtitle
//! caching, by decision; the `api_keys` rotation is the quota mitigation.

mod catalog;
mod metadata;
mod simulation;
mod simulations;
mod subtitles;

pub use catalog::{
    get_media_movie, get_media_search, get_show_season, get_shows_search,
    EpisodeDto, MediaSearchQuery, MovieDto, SearchQuery, SeasonDto,
    SeasonResponse, ShowDto, ShowHitDto,
};
use metadata::cdn_url;
pub use metadata::{
    parse_detail, parse_movie_detail, parse_movie_search, parse_search,
    parse_season, FakeShowMeta, UreqMediaMeta,
};
#[cfg(test)]
use simulation::sim_seed;
use simulation::{default_media_type, detail_dto, summary_dto};
pub use simulation::{
    post_simulate, GainBandDto, GainSupersenseDto, SimEpisodeIn,
    SimulateShowBody, SimulationDetail, SimulationSummary, SIMULATE_BODY_LIMIT,
};
pub use simulations::{
    delete_simulation, get_simulation, get_simulations, SimulationsQuery,
};
pub use subtitles::{
    post_episode_subtitles, post_media_subtitles, post_parse_subtitles,
    EpisodePayload, EpisodeSubtitlesBody, LemmaCount, MediaSubtitlesBody,
    ParseSubtitlesBody, PARSE_BODY_LIMIT,
};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::opensubs::{next_utc_midnight_ms, FetchError, SubtitleQuery};
use crate::AppState;
use crate::{savi_info, savi_notice};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use savi_core::event::now_ms;
use savi_core::subtitle::{parse_subtitles, speaking_time_ms, SubtitleLine};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

const TMDB_BASE: &str = "https://api.themoviedb.org/3";

const TMDB_IMAGE_BASE: &str = "https://image.tmdb.org/t/p/w500";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

/// Search results shown to the user — the first page is already
/// relevance-ranked and a picker wants a shortlist, not a catalog.
const SEARCH_CAP: usize = 10;

// ── TMDB metadata seam ───────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct ShowHit {
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShowDetail {
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
    /// TMDB `vote_average` — the issue's "IMDB rating (or similar)".
    pub rating: Option<f64>,
    pub genres: Vec<String>,
    pub season_count: i32,
    pub aliases: Vec<String>,
    pub seasons: Vec<SeasonMeta>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonMeta {
    pub season_number: i32,
    pub name: String,
    pub episode_count: i32,
    pub air_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpisodeMeta {
    pub episode_number: i32,
    pub air_date: Option<String>,
    pub overview: Option<String>,
    pub name: Option<String>,
    /// TMDB frequently omits runtimes; the client substitutes an editable
    /// default rather than the server guessing.
    pub runtime_minutes: Option<f64>,
}

/// A film's full detail — the movie counterpart to `ShowDetail`. TMDB's
/// `/search/movie` carries neither `runtime` nor genre NAMES (only ids), so
/// (mirroring why `show_detail` is a separate call from `search_tv`) a movie
/// pick needs its own `/movie/{id}` round trip before it can be simulated.
#[derive(Debug, Clone, PartialEq)]
pub struct MovieDetail {
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
    pub rating: Option<f64>,
    pub genres: Vec<String>,
    /// TMDB `runtime` — whole-film minutes, frequently null (same "let the
    /// client substitute an editable default" posture as `EpisodeMeta`).
    pub runtime_minutes: Option<f64>,
}

#[derive(Debug)]
pub enum MetaError {
    NotFound,
    Upstream(String),
}

pub trait MediaMetaProvider: Send + Sync {
    fn search_tv(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError>;
    fn search_movie(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError>;
    fn show_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError>;
    fn movie_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<MovieDetail, MetaError>;
    fn season(
        &self,
        token: &str,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError>;
}

/// Configured metadata lookup; `None` on `AppState` → the two `/v2/shows`
/// metadata routes answer 501 (same degradation as posters).
pub struct MediaMetaState {
    token: String,
    provider: Arc<dyn MediaMetaProvider>,
}

impl MediaMetaState {
    pub fn from_env() -> Option<Arc<Self>> {
        let token = std::env::var("TMDB_READ_TOKEN")
            .ok()
            .filter(|t| !t.trim().is_empty())?;
        savi_notice!("shows: TMDB metadata configured");
        Some(Arc::new(Self {
            token,
            provider: Arc::new(UreqMediaMeta),
        }))
    }

    /// Assemble from parts — the test seam.
    pub fn from_parts(
        token: &str,
        provider: Arc<dyn MediaMetaProvider>,
    ) -> Arc<Self> {
        Arc::new(Self {
            token: token.to_string(),
            provider,
        })
    }

    fn search_tv(&self, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        self.provider.search_tv(&self.token, query)
    }

    fn search_movie(&self, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        self.provider.search_movie(&self.token, query)
    }

    pub(crate) fn show_detail(
        &self,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError> {
        self.provider.show_detail(&self.token, tmdb_id)
    }

    fn movie_detail(&self, tmdb_id: i64) -> Result<MovieDetail, MetaError> {
        self.provider.movie_detail(&self.token, tmdb_id)
    }

    fn season(
        &self,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError> {
        self.provider.season(&self.token, tmdb_id, season_number)
    }
}

#[cfg(test)]
mod tests;
