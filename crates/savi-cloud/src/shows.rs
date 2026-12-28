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

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use savi_core::event::now_ms;
use savi_core::subtitle::{parse_subtitles, speaking_time_ms, SubtitleLine};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::opensubs::{next_utc_midnight_ms, FetchError, SubtitleQuery};
use crate::AppState;
use crate::{savi_info, savi_notice};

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

/// The real transport (blocking ureq; handlers wrap in `spawn_blocking`).
pub struct UreqMediaMeta;

impl MediaMetaProvider for UreqMediaMeta {
    fn search_tv(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/tv?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_search(&tmdb_get(token, &url)?))
    }

    fn search_movie(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/movie?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_movie_search(&tmdb_get(token, &url)?))
    }

    fn show_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError> {
        let url = format!(
            "{TMDB_BASE}/tv/{tmdb_id}?append_to_response=alternative_titles"
        );
        let body = tmdb_get(token, &url)?;
        parse_detail(&body).ok_or(MetaError::NotFound)
    }

    fn movie_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<MovieDetail, MetaError> {
        let body = tmdb_get(token, &format!("{TMDB_BASE}/movie/{tmdb_id}"))?;
        parse_movie_detail(&body).ok_or(MetaError::NotFound)
    }

    fn season(
        &self,
        token: &str,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError> {
        let body = tmdb_get(
            token,
            &format!("{TMDB_BASE}/tv/{tmdb_id}/season/{season_number}"),
        )?;
        let episodes = parse_season(&body);
        if episodes.is_empty() {
            Err(MetaError::NotFound)
        } else {
            Ok(episodes)
        }
    }
}

fn tmdb_get(token: &str, url: &str) -> Result<serde_json::Value, MetaError> {
    let resp = ureq::get(url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json")
        .timeout(REQUEST_TIMEOUT)
        .call();
    match resp {
        Ok(r) => r
            .into_json()
            .map_err(|e| MetaError::Upstream(e.to_string())),
        Err(ureq::Error::Status(404, _)) => Err(MetaError::NotFound),
        Err(ureq::Error::Status(code, _)) => {
            Err(MetaError::Upstream(format!("TMDB HTTP {code}")))
        }
        Err(e) => Err(MetaError::Upstream(e.to_string())),
    }
}

/// TMDB search payload → hits (TV field names: `name` / `first_air_date`).
pub fn parse_search(body: &serde_json::Value) -> Vec<ShowHit> {
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    results
        .iter()
        .filter_map(|r| {
            Some(ShowHit {
                tmdb_id: r.get("id").and_then(|v| v.as_i64())?,
                title: r.get("name").and_then(|v| v.as_str())?.to_string(),
                year: year_of(r.get("first_air_date")),
                poster_path: r
                    .get("poster_path")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            })
        })
        .collect()
}

/// TMDB movie search payload → hits (movie field names: `title` /
/// `release_date`, vs. TV's `name` / `first_air_date`).
pub fn parse_movie_search(body: &serde_json::Value) -> Vec<ShowHit> {
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    results
        .iter()
        .filter_map(|r| {
            Some(ShowHit {
                tmdb_id: r.get("id").and_then(|v| v.as_i64())?,
                title: r.get("title").and_then(|v| v.as_str())?.to_string(),
                year: year_of(r.get("release_date")),
                poster_path: r
                    .get("poster_path")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            })
        })
        .collect()
}

/// TMDB `/tv/{id}` payload → detail (genre NAMES live here; search only has
/// ids, which is why the season endpoint owns genres + rating).
pub fn parse_detail(body: &serde_json::Value) -> Option<ShowDetail> {
    Some(ShowDetail {
        tmdb_id: body.get("id").and_then(|v| v.as_i64())?,
        title: body.get("name").and_then(|v| v.as_str())?.to_string(),
        year: year_of(body.get("first_air_date")),
        poster_path: body
            .get("poster_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        rating: body
            .get("vote_average")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
        genres: body
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|genres| {
                genres
                    .iter()
                    .filter_map(|g| g.get("name").and_then(|v| v.as_str()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        season_count: body
            .get("number_of_seasons")
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32,
        aliases: body
            .get("original_name")
            .and_then(|v| v.as_str())
            .into_iter()
            .chain(
                body.pointer("/alternative_titles/results")
                    .and_then(|v| v.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.get("title").and_then(|v| v.as_str())),
            )
            .map(str::to_string)
            .collect(),
        seasons: body
            .get("seasons")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|v| {
                Some(SeasonMeta {
                    season_number: v.get("season_number")?.as_i64()? as i32,
                    name: v
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    episode_count: v
                        .get("episode_count")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0) as i32,
                    air_date: v
                        .get("air_date")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                })
            })
            .collect(),
    })
}

/// TMDB `/movie/{id}` payload → detail (movie field names: `title` /
/// `release_date` / `runtime`, vs. TV's `name` / `first_air_date` / a season
/// list). `runtime` is minutes and frequently null, same posture as an
/// episode's runtime.
pub fn parse_movie_detail(body: &serde_json::Value) -> Option<MovieDetail> {
    Some(MovieDetail {
        tmdb_id: body.get("id").and_then(|v| v.as_i64())?,
        title: body.get("title").and_then(|v| v.as_str())?.to_string(),
        year: year_of(body.get("release_date")),
        poster_path: body
            .get("poster_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        rating: body
            .get("vote_average")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
        genres: body
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|genres| {
                genres
                    .iter()
                    .filter_map(|g| g.get("name").and_then(|v| v.as_str()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        runtime_minutes: body
            .get("runtime")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
    })
}

/// TMDB `/tv/{id}/season/{n}` payload → per-episode metadata.
pub fn parse_season(body: &serde_json::Value) -> Vec<EpisodeMeta> {
    let Some(episodes) = body.get("episodes").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    episodes
        .iter()
        .filter_map(|e| {
            Some(EpisodeMeta {
                episode_number: e
                    .get("episode_number")
                    .and_then(|v| v.as_i64())?
                    as i32,
                air_date: e
                    .get("air_date")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                overview: e
                    .get("overview")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string),
                name: e
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                runtime_minutes: e
                    .get("runtime")
                    .and_then(|v| v.as_f64())
                    .filter(|r| *r > 0.0),
            })
        })
        .collect()
}

fn year_of(date: Option<&serde_json::Value>) -> Option<i32> {
    date.and_then(|v| v.as_str())
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse().ok())
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'~' => out.push(*b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn cdn_url(path: Option<&str>) -> Option<String> {
    path.map(|p| format!("{TMDB_IMAGE_BASE}{p}"))
}

/// Scripted metadata provider for tests.
#[derive(Default)]
pub struct FakeShowMeta {
    hits: HashMap<String, Vec<ShowHit>>,
    shows: HashMap<i64, ShowDetail>,
    seasons: HashMap<(i64, i32), Vec<EpisodeMeta>>,
    movie_hits: HashMap<String, Vec<ShowHit>>,
    movies: HashMap<i64, MovieDetail>,
}

impl FakeShowMeta {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_hits(mut self, query: &str, hits: Vec<ShowHit>) -> Self {
        self.hits.insert(query.to_string(), hits);
        self
    }

    pub fn with_show(mut self, detail: ShowDetail) -> Self {
        self.shows.insert(detail.tmdb_id, detail);
        self
    }

    pub fn with_season(
        mut self,
        tmdb_id: i64,
        season_number: i32,
        episodes: Vec<EpisodeMeta>,
    ) -> Self {
        self.seasons.insert((tmdb_id, season_number), episodes);
        self
    }

    pub fn with_movie_hits(mut self, query: &str, hits: Vec<ShowHit>) -> Self {
        self.movie_hits.insert(query.to_string(), hits);
        self
    }

    pub fn with_movie(mut self, detail: MovieDetail) -> Self {
        self.movies.insert(detail.tmdb_id, detail);
        self
    }
}

impl MediaMetaProvider for FakeShowMeta {
    fn search_tv(
        &self,
        _token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        Ok(self.hits.get(query).cloned().unwrap_or_default())
    }

    fn search_movie(
        &self,
        _token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        Ok(self.movie_hits.get(query).cloned().unwrap_or_default())
    }

    fn show_detail(
        &self,
        _token: &str,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError> {
        self.shows.get(&tmdb_id).cloned().ok_or(MetaError::NotFound)
    }

    fn movie_detail(
        &self,
        _token: &str,
        tmdb_id: i64,
    ) -> Result<MovieDetail, MetaError> {
        self.movies
            .get(&tmdb_id)
            .cloned()
            .ok_or(MetaError::NotFound)
    }

    fn season(
        &self,
        _token: &str,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError> {
        self.seasons
            .get(&(tmdb_id, season_number))
            .cloned()
            .ok_or(MetaError::NotFound)
    }
}

// ── Handlers: metadata ───────────────────────────────────────────────────

fn meta_error(e: MetaError) -> ApiError {
    match e {
        MetaError::NotFound => ApiError::new(
            StatusCode::NOT_FOUND,
            "TMDB knows no such show/season",
        ),
        MetaError::Upstream(message) => {
            ApiError::bad_gateway(format!("TMDB: {message}"))
        }
    }
}

#[derive(Deserialize)]
pub struct SearchQuery {
    query: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowHitDto {
    tmdb_id: i64,
    title: String,
    year: Option<i32>,
    poster_url: Option<String>,
}

/// `GET /v2/shows/search?query=` — TMDB TV search for the simulation picker.
/// TV-only: a season selector has no meaning for films. Kept byte-identical
/// for shipped desktop builds (SV-48); delegates to the shared core below.
pub async fn get_shows_search(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    media_search(&state, &q.query, "tv").await
}

#[derive(Deserialize)]
pub struct MediaSearchQuery {
    q: String,
    #[serde(rename = "type")]
    media_type: String,
}

/// `GET /v2/media/search?q=&type=tv|movie` — TMDB search over either media
/// type (SV-48). `type` is required: unlike the legacy TV-only route, there
/// is no default worth guessing.
pub async fn get_media_search(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Query(q): Query<MediaSearchQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    media_search(&state, &q.q, &q.media_type).await
}

/// Shared search core: TMDB TV or movie search, capped and CDN-joined. Both
/// `get_shows_search` (fixed `"tv"`) and `get_media_search` (`type` from the
/// query string) go through this so the lookup + shaping logic exists once.
async fn media_search(
    state: &Arc<AppState>,
    query: &str,
    media_type: &str,
) -> ApiResult<Json<serde_json::Value>> {
    let Some(media) = state.media.clone() else {
        return Err(ApiError::not_implemented("show search is not configured"));
    };
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err(ApiError::bad_request("query is required"));
    }
    let is_movie = match media_type {
        "tv" => false,
        "movie" => true,
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown type {other:?}"
            )))
        }
    };
    let hits = tokio::task::spawn_blocking(move || {
        if is_movie {
            media.search_movie(&query)
        } else {
            media.search_tv(&query)
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("show search task: {e}")))?
    .map_err(meta_error)?;
    let results: Vec<ShowHitDto> = hits
        .into_iter()
        .take(SEARCH_CAP)
        .map(|h| ShowHitDto {
            tmdb_id: h.tmdb_id,
            title: h.title,
            year: h.year,
            poster_url: cdn_url(h.poster_path.as_deref()),
        })
        .collect();
    Ok(Json(serde_json::json!({ "results": results })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonResponse {
    show: ShowDto,
    season: SeasonDto,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowDto {
    tmdb_id: i64,
    title: String,
    year: Option<i32>,
    poster_url: Option<String>,
    rating: Option<f64>,
    genres: Vec<String>,
    season_count: i32,
    aliases: Vec<String>,
    seasons: Vec<SeasonMeta>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonDto {
    season_number: i32,
    episodes: Vec<EpisodeDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeDto {
    episode_number: i32,
    air_date: Option<String>,
    overview: Option<String>,
    name: Option<String>,
    runtime_minutes: Option<f64>,
}

/// `GET /v2/shows/{tmdbId}/season/{n}` — show detail (genres by NAME, rating,
/// poster) + the season's episode list with runtimes. Two TMDB calls in one
/// round trip, because the simulate request wants all of it together.
pub async fn get_show_season(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Path((tmdb_id, season_number)): Path<(i64, i32)>,
) -> ApiResult<Json<SeasonResponse>> {
    let Some(shows) = state.media.clone() else {
        return Err(ApiError::not_implemented(
            "show metadata is not configured",
        ));
    };
    let (detail, episodes) = tokio::task::spawn_blocking(move || {
        let detail = shows.show_detail(tmdb_id)?;
        let episodes = shows.season(tmdb_id, season_number)?;
        Ok::<_, MetaError>((detail, episodes))
    })
    .await
    .map_err(|e| ApiError::internal(format!("season task: {e}")))?
    .map_err(meta_error)?;

    Ok(Json(SeasonResponse {
        show: ShowDto {
            tmdb_id: detail.tmdb_id,
            title: detail.title,
            year: detail.year,
            poster_url: cdn_url(detail.poster_path.as_deref()),
            rating: detail.rating,
            genres: detail.genres,
            season_count: detail.season_count,
            aliases: detail.aliases,
            seasons: detail.seasons,
        },
        season: SeasonDto {
            season_number,
            episodes: episodes
                .into_iter()
                .map(|e| EpisodeDto {
                    episode_number: e.episode_number,
                    air_date: e.air_date,
                    overview: e.overview,
                    name: e.name,
                    runtime_minutes: e.runtime_minutes,
                })
                .collect(),
        },
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovieDto {
    tmdb_id: i64,
    title: String,
    year: Option<i32>,
    poster_url: Option<String>,
    rating: Option<f64>,
    genres: Vec<String>,
    runtime_minutes: Option<f64>,
}

/// `GET /v2/media/movie/{tmdbId}` — a film's full detail (SV-48): the movie
/// counterpart to `GET /v2/shows/{tmdbId}/season/{n}`. One TMDB call — movie
/// search carries neither runtime nor genre names, so detail always needs
/// this round trip before a movie can be simulated.
pub async fn get_media_movie(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Path(tmdb_id): Path<i64>,
) -> ApiResult<Json<MovieDto>> {
    let Some(media) = state.media.clone() else {
        return Err(ApiError::not_implemented(
            "show metadata is not configured",
        ));
    };
    let detail =
        tokio::task::spawn_blocking(move || media.movie_detail(tmdb_id))
            .await
            .map_err(|e| ApiError::internal(format!("movie detail task: {e}")))?
            .map_err(meta_error)?;
    Ok(Json(MovieDto {
        tmdb_id: detail.tmdb_id,
        title: detail.title,
        year: detail.year,
        poster_url: cdn_url(detail.poster_path.as_deref()),
        rating: detail.rating,
        genres: detail.genres,
        runtime_minutes: detail.runtime_minutes,
    }))
}

// ── Handlers: subtitles ──────────────────────────────────────────────────

/// One processed episode — what the client holds between the staged fetches
/// and posts back to `/v2/shows/simulate`. Serialize AND Deserialize: the
/// same shape goes out here and comes back there.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodePayload {
    pub episode_number: i32,
    /// Analyzer-reportable lemma → occurrences, first-seen order.
    pub lemma_counts: Vec<LemmaCount>,
    /// RAW whitespace tokens, function words included — the WPM numerator.
    pub token_count: u64,
    /// Overlap-merged cue time (silences excluded) — the WPM denominator.
    pub speaking_ms: i64,
    pub cue_count: usize,
    pub subtitle_file_name: Option<String>,
    /// Where the file came from: `"upload"` (the user's own cached file) or
    /// `"opensubtitles"`. Uploads outrank the provider on fetch.
    pub source: String,
}

/// `EpisodePayload::source` values.
const SOURCE_UPLOAD: &str = "upload";
const SOURCE_OPENSUBTITLES: &str = "opensubtitles";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaCount {
    pub lemma: String,
    pub count: u32,
    /// Occurrences NOT in cue-initial position (where Spanish capitalizes
    /// everything), and how many of those were capitalized anyway — the
    /// evidence the simulation uses to spot character names it never met in
    /// the user's capture history. Old payloads default to 0 = no evidence.
    #[serde(default)]
    pub mid_cue_count: u32,
    #[serde(default)]
    pub mid_cue_upper: u32,
}

use savi_core::subtitle::scrub_cc;

/// Tokenize + lemmatize parsed cues into the per-episode payload. 501 when
/// no analyzer exists for `lang` (same rule as every Level-2 route).
fn process_lines(
    state: &AppState,
    lang: &str,
    episode_number: i32,
    lines: &[SubtitleLine],
    file_name: Option<String>,
    source: &str,
) -> ApiResult<EpisodePayload> {
    let Some(analyzer) = state.analyzers.get(lang) else {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {lang:?}"
        )));
    };
    #[derive(Default)]
    struct Tally {
        count: u32,
        mid_cue_count: u32,
        mid_cue_upper: u32,
    }
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, Tally> = HashMap::new();
    let mut token_count: u64 = 0;
    for line in lines {
        let dialogue = scrub_cc(&line.text);
        token_count += dialogue.split_whitespace().count() as u64;
        // analyze (not reportable_lemmas): positions matter — the first token
        // of a cue is capitalized because Spanish capitalizes sentence
        // starts, so only mid-cue tokens carry case evidence about names.
        for (position, token) in
            analyzer.analyze(&dialogue).into_iter().enumerate()
        {
            if !token.is_reportable() {
                continue;
            }
            let tally = match counts.get_mut(&token.lemma) {
                Some(t) => t,
                None => {
                    order.push(token.lemma.clone());
                    counts.entry(token.lemma.clone()).or_default()
                }
            };
            tally.count += 1;
            if position > 0 {
                tally.mid_cue_count += 1;
                if token.surface.chars().next().is_some_and(char::is_uppercase)
                {
                    tally.mid_cue_upper += 1;
                }
            }
        }
    }
    Ok(EpisodePayload {
        episode_number,
        lemma_counts: order
            .into_iter()
            .map(|lemma| {
                let tally = &counts[&lemma];
                LemmaCount {
                    count: tally.count,
                    mid_cue_count: tally.mid_cue_count,
                    mid_cue_upper: tally.mid_cue_upper,
                    lemma,
                }
            })
            .collect(),
        token_count,
        speaking_ms: speaking_time_ms(lines),
        cue_count: lines.len(),
        subtitle_file_name: file_name,
        source: source.to_string(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSubtitlesBody {
    lang: String,
    tmdb_id: i64,
    season_number: i32,
    episode_number: i32,
}

/// `POST /v2/shows/episode-subtitles` — fetch + process ONE episode's
/// subtitles from OpenSubtitles under the user's own keys, rotating past
/// quota-exhausted ones. Nothing is persisted; the payload goes back to the
/// client (the staged pipeline's progress unit). Kept byte-identical for
/// shipped desktop builds (SV-48); delegates to `fetch_subtitles` below.
///
/// Status vocabulary (the UI branches on these BEFORE its generic error
/// copy): 412 = no key stored → settings prompt; 404 = no subtitles → upload
/// fallback; 429 = every key exhausted (message carries the reset); 502 =
/// upstream trouble, retryable; 501 = no analyzer for the language.
pub async fn post_episode_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<EpisodeSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    let query = SubtitleQuery::Episode {
        lang: body.lang,
        tmdb_id: body.tmdb_id,
        season_number: body.season_number,
        episode_number: body.episode_number,
    };
    fetch_subtitles(&state, &user, query).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSubtitlesBody {
    lang: String,
    #[serde(default = "default_media_type")]
    media_type: String,
    tmdb_id: i64,
    #[serde(default)]
    season_number: Option<i32>,
    #[serde(default)]
    episode_number: Option<i32>,
}

/// `POST /v2/media/subtitles` — the media-type-neutral fetch route (SV-48):
/// same pipeline as `/v2/shows/episode-subtitles`, but the query can name a
/// whole film instead of one episode. A `"tv"` request still needs
/// `seasonNumber` + `episodeNumber`; a `"movie"` one needs neither — TMDB
/// films have no season/episode concept, and OpenSubtitles' own `Movie` arm
/// omits those params entirely rather than sending zeros (see opensubs.rs).
pub async fn post_media_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<MediaSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    let query = match body.media_type.as_str() {
        "tv" => {
            let (Some(season_number), Some(episode_number)) =
                (body.season_number, body.episode_number)
            else {
                return Err(ApiError::bad_request(
                    "seasonNumber and episodeNumber are required for a series",
                ));
            };
            SubtitleQuery::Episode {
                lang: body.lang,
                tmdb_id: body.tmdb_id,
                season_number,
                episode_number,
            }
        }
        "movie" => SubtitleQuery::Movie {
            lang: body.lang,
            tmdb_id: body.tmdb_id,
        },
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown mediaType {other:?}"
            )))
        }
    };
    fetch_subtitles(&state, &user, query).await
}

/// Shared subtitle fetch/process pipeline (SV-48): analyzer check, then the
/// user's own cached upload (Episode arm only — `subtitle_uploads`' primary
/// key is `(user_id, lang, tmdb_id, season_number, episode_number)` with
/// `season_number`/`episode_number` both `NOT NULL`, so a film — which has
/// neither — has nowhere to cache to without a schema change; deferred, not
/// declined), then key rotation across OpenSubtitles. A film's payload
/// always reports `episodeNumber: 1` — the same "one element" convention
/// `post_simulate` uses for a movie's `episodes` array.
async fn fetch_subtitles(
    state: &Arc<AppState>,
    user: &str,
    query: SubtitleQuery,
) -> ApiResult<Json<EpisodePayload>> {
    let lang = query.lang().to_string();
    // Analyzer check first: a missing language must not consume quota.
    if state.analyzers.get(&lang).is_none() {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {lang:?}"
        )));
    }

    // The user's own cached upload outranks OpenSubtitles: it is exactly the
    // file they chose, costs no quota, and answers even with no key stored —
    // so key checks come after. (Content was validated at upload time; a
    // parse failure here would mean a served-format regression, worth a 500.)
    let (episode_number, upload) = match &query {
        SubtitleQuery::Episode {
            tmdb_id,
            season_number,
            episode_number,
            ..
        } => {
            let upload = state
                .store
                .subtitle_upload_get(
                    user,
                    &lang,
                    *tmdb_id,
                    *season_number,
                    *episode_number,
                )
                .await?;
            (*episode_number, upload)
        }
        SubtitleQuery::Movie { .. } => (1, None),
    };
    if let Some(upload) = upload {
        let lines = parse_subtitles(&upload.content).map_err(|e| {
            ApiError::internal(format!("cached upload no longer parses: {e}"))
        })?;
        return process_lines(
            state,
            &lang,
            episode_number,
            &lines,
            upload.file_name,
            SOURCE_UPLOAD,
        )
        .map(Json);
    }
    let keys = state.store.api_keys(user, Some("opensubtitles")).await?;
    if keys.is_empty() {
        return Err(ApiError::new(
            StatusCode::PRECONDITION_FAILED,
            "no OpenSubtitles API key. Add one in Settings",
        ));
    }
    let now = now_ms();
    let usable: Vec<_> = keys
        .iter()
        .filter(|k| k.exhausted_until_ms <= now)
        .collect();
    if usable.is_empty() {
        return Err(all_keys_exhausted(&keys));
    }

    for key in usable {
        let subs = state.subs.clone();
        let api_key = key.key_value.clone();
        let q = query.clone();
        let fetched =
            tokio::task::spawn_blocking(move || subs.fetch(&api_key, &q))
                .await
                .map_err(|e| {
                    ApiError::internal(format!("subtitle task: {e}"))
                })?;
        match fetched {
            Ok(download) => {
                let lines =
                    parse_subtitles(&download.content).map_err(|e| {
                        ApiError::bad_gateway(format!(
                            "OpenSubtitles sent an unparseable file: {e}"
                        ))
                    })?;
                if lines.is_empty() {
                    return Err(ApiError::bad_gateway(
                        "OpenSubtitles file held no usable cues",
                    ));
                }
                return process_lines(
                    state,
                    &lang,
                    episode_number,
                    &lines,
                    Some(download.file_name),
                    SOURCE_OPENSUBTITLES,
                )
                .map(Json);
            }
            Err(FetchError::NotFound) => {
                let noun = match &query {
                    SubtitleQuery::Movie { .. } => "film",
                    SubtitleQuery::Episode { .. } => "episode",
                };
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    format!(
                        "no subtitles on OpenSubtitles for this {noun}. \
                         Upload a file instead"
                    ),
                ));
            }
            Err(FetchError::Quota) => {
                // Park the key until the provider's reset, try the next one.
                state
                    .store
                    .api_key_mark_exhausted(
                        user,
                        &key.id,
                        next_utc_midnight_ms(now),
                    )
                    .await?;
                continue;
            }
            Err(FetchError::Upstream(message)) => {
                return Err(ApiError::bad_gateway(format!(
                    "OpenSubtitles: {message}"
                )));
            }
        }
    }
    let keys = state.store.api_keys(user, Some("opensubtitles")).await?;
    Err(all_keys_exhausted(&keys))
}

fn all_keys_exhausted(keys: &[crate::store::ApiKeyRow]) -> ApiError {
    let reset = keys
        .iter()
        .map(|k| k.exhausted_until_ms)
        .filter(|m| *m > 0)
        .min()
        .unwrap_or(0);
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!(
            "every OpenSubtitles key has hit its daily download quota. Resets \
             at UTC midnight \
             (epoch ms {reset}); add another key in Settings to continue now"
        ),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseSubtitlesBody {
    lang: String,
    episode_number: i32,
    #[serde(default)]
    file_name: Option<String>,
    content: String,
    /// With BOTH present, the raw file is cached under its episode identity
    /// and answers future episode-subtitles fetches for it (replace on
    /// re-upload). Absent, the parse is one-shot — nothing persists.
    #[serde(default)]
    tmdb_id: Option<i64>,
    #[serde(default)]
    season_number: Option<i32>,
}

/// Uploaded files can be generous; a season's simulate call is capped
/// separately.
pub const PARSE_BODY_LIMIT: usize = 4 * 1024 * 1024;

/// `POST /v2/shows/parse-subtitles` — the upload fallback: process a
/// user-supplied SRT/VTT file into the same per-episode payload the fetch
/// route returns.
pub async fn post_parse_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<ParseSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    if body.content.len() > 2 * 1024 * 1024 {
        return Err(ApiError::bad_request(
            "subtitle file too large (2 MB max)",
        ));
    }
    let lines = parse_subtitles(&body.content).map_err(|e| {
        ApiError::bad_request(format!("could not parse subtitle file: {e}"))
    })?;
    if lines.is_empty() {
        return Err(ApiError::bad_request(
            "subtitle file held no usable cues: expected SRT, WebVTT or \
                 TTML/DFXP (Netflix .xml)",
        ));
    }
    // Cache AFTER validation so only files that actually parse are ever
    // served back from the cache.
    if let (Some(tmdb_id), Some(season_number)) =
        (body.tmdb_id, body.season_number)
    {
        state
            .store
            .subtitle_upload_put(
                &user,
                crate::store::SubtitleUploadRow {
                    lang: body.lang.clone(),
                    tmdb_id,
                    season_number,
                    episode_number: body.episode_number,
                    file_name: body.file_name.clone(),
                    content: body.content.clone(),
                    created_at_ms: now_ms(),
                },
            )
            .await?;
    }
    process_lines(
        &state,
        &body.lang,
        body.episode_number,
        &lines,
        body.file_name,
        SOURCE_UPLOAD,
    )
    .map(Json)
}

// ── Handlers: simulate + watchlist CRUD ──────────────────────────────────

/// A season's simulate payload can be MBs of lemma counts; axum's 2 MiB
/// default would clip long seasons.
pub const SIMULATE_BODY_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateShowBody {
    lang: String,
    tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48). Omitted = `"tv"`, so every pre-SV-48
    /// client (which never sends this field) keeps simulating a series.
    #[serde(default = "default_media_type")]
    media_type: String,
    /// Required for `"tv"`, absent for `"movie"` — validated in
    /// `post_simulate`, not here: the store column is nullable, so nothing
    /// downstream catches a missing season on its own.
    #[serde(default)]
    season_number: Option<i32>,
    title: String,
    #[serde(default)]
    poster_url: Option<String>,
    #[serde(default)]
    rating: Option<f64>,
    #[serde(default)]
    genres: Vec<String>,
    reviews_per_day: f64,
    view_minutes_per_day: f64,
    /// Watch with inline glossing on — the extension's default posture, so
    /// omitted means true. Users turn it off to simulate harder, unaided
    /// watching; the choice rides the watchlist row because it changes how
    /// `knownRatio` reads.
    #[serde(default = "default_true")]
    watch_glossed: bool,
    episodes: Vec<SimEpisodeIn>,
}

fn default_true() -> bool {
    true
}

fn default_media_type() -> String {
    "tv".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimEpisodeIn {
    episode_number: i32,
    /// The FINAL runtime (TMDB value or the user's edit of a missing one).
    runtime_minutes: f64,
    token_count: u64,
    speaking_ms: i64,
    lemma_counts: Vec<LemmaCount>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationSummary {
    id: String,
    lang: String,
    tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48).
    media_type: String,
    /// `None` for a film, which has no season.
    season_number: Option<i32>,
    title: String,
    poster_url: Option<String>,
    rating: Option<f64>,
    genres: Vec<String>,
    episode_count: i32,
    total_runtime_minutes: f64,
    known_ratio: f64,
    gain_per_hour: f64,
    gained_count: i32,
    /// New words the show introduces into the review pipeline (no prior
    /// card). `gained_count` is the subset predicted to reach 21d stability
    /// within the settle horizon.
    seeded_count: i32,
    words_per_minute: f64,
    speaking_ms: i64,
    token_count: i64,
    reviews_per_day: f64,
    view_minutes_per_day: f64,
    watch_glossed: bool,
    sim_days: i32,
    created_at_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationDetail {
    #[serde(flatten)]
    summary: SimulationSummary,
    /// False for languages without frequency data — the client hides the
    /// distribution panel, while core metrics still stand. Supersenses are
    /// optional inside an otherwise available distribution.
    distribution_available: bool,
    gain_bands: Vec<GainBandDto>,
    /// Gains with no frequency-band assignment (off-list words). Only
    /// meaningful when `distribution_available`.
    gain_off_list: i64,
    gain_supersenses: Vec<GainSupersenseDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GainBandDto {
    /// 1-based 1000-lemma band.
    band: i32,
    /// "1–1000" style display label.
    label: String,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GainSupersenseDto {
    /// WordNet lexicographer domain, e.g. `noun.food`.
    domain: String,
    label: String,
    count: i64,
}

fn summary_dto(
    row: crate::store::ShowSimulationRow,
    genres: Vec<String>,
) -> SimulationSummary {
    SimulationSummary {
        id: row.id,
        lang: row.lang,
        tmdb_id: row.tmdb_id,
        media_type: row.media_type,
        season_number: row.season_number,
        title: row.title,
        poster_url: row.poster_url,
        rating: row.rating,
        genres,
        episode_count: row.episode_count,
        total_runtime_minutes: row.total_runtime_minutes,
        known_ratio: row.known_ratio,
        gain_per_hour: row.gain_per_hour,
        gained_count: row.gained_count,
        seeded_count: row.seeded_count,
        words_per_minute: row.words_per_minute,
        speaking_ms: row.speaking_ms,
        token_count: row.token_count,
        reviews_per_day: row.reviews_per_day,
        view_minutes_per_day: row.view_minutes_per_day,
        watch_glossed: row.watch_glossed,
        sim_days: row.sim_days,
        created_at_ms: row.created_at_ms,
    }
}

fn detail_dto(
    row: crate::store::ShowSimulationRow,
    genres: Vec<String>,
    gains: &[crate::store::SimGainRow],
    distribution_available: bool,
) -> SimulationDetail {
    use std::collections::BTreeMap;
    let mut bands: BTreeMap<i32, i64> = BTreeMap::new();
    let mut off_list = 0i64;
    let mut domains: HashMap<String, i64> = HashMap::new();
    for gain in gains {
        match gain.band {
            Some(band) => *bands.entry(band).or_default() += 1,
            None => off_list += 1,
        }
        if let Some(domain) = &gain.supersense {
            *domains.entry(domain.clone()).or_default() += 1;
        }
    }
    let gain_bands = if distribution_available {
        bands
            .into_iter()
            .map(|(band, count)| GainBandDto {
                band,
                label: format!(
                    "{}–{}",
                    (band as i64 - 1) * 1000 + 1,
                    band as i64 * 1000
                ),
                count,
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut gain_supersenses: Vec<GainSupersenseDto> = domains
        .into_iter()
        .map(|(domain, count)| GainSupersenseDto {
            label: crate::supersense::pretty(&domain),
            domain,
            count,
        })
        .collect();
    gain_supersenses.sort_by(|a, b| {
        b.count.cmp(&a.count).then_with(|| a.domain.cmp(&b.domain))
    });
    SimulationDetail {
        summary: summary_dto(row, genres),
        distribution_available,
        gain_bands,
        gain_off_list: if distribution_available { off_list } else { 0 },
        gain_supersenses,
    }
}

/// The user's `review.glossThreshold` setting — the same number real
/// watching glosses against (default 0.8, mirroring the extension).
async fn gloss_threshold(state: &AppState, user: &str) -> f64 {
    match state.store.settings(user).await {
        Ok(settings) => settings
            .get("review")
            .and_then(|row| row.value.get("glossThreshold"))
            .and_then(|v| v.as_f64())
            .filter(|t| (0.0..=1.0).contains(t))
            .unwrap_or(0.8),
        Err(_) => 0.8,
    }
}

/// `POST /v2/shows/simulate` — the staged pipeline's final compute call: run
/// the combined + counterfactual FSRS simulation over the posted per-episode
/// payloads against the user's current deck, persist the result (REPLACE on
/// user+lang+show+season), answer the full detail. See
/// docs/learning/show-simulation.md.
pub async fn post_simulate(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<SimulateShowBody>,
) -> ApiResult<Json<SimulationDetail>> {
    if body.episodes.is_empty() {
        return Err(ApiError::bad_request("episodes must not be empty"));
    }
    if body.view_minutes_per_day <= 0.0 {
        return Err(ApiError::bad_request(
            "viewMinutesPerDay must be positive",
        ));
    }
    if body.episodes.iter().any(|e| e.runtime_minutes <= 0.0) {
        return Err(ApiError::bad_request(
            "every episode needs a positive runtimeMinutes",
        ));
    }
    let title = body.title.trim().to_string();
    if title.is_empty() {
        return Err(ApiError::bad_request("title is required"));
    }
    // SV-48: pair mediaType with what it implies. The store's season column
    // is nullable now, so nothing below this catches a "tv" request that
    // forgot seasonNumber on its own.
    match body.media_type.as_str() {
        "tv" => {
            if body.season_number.is_none() {
                return Err(ApiError::bad_request(
                    "seasonNumber is required for a series",
                ));
            }
        }
        "movie" => {
            if body.episodes.len() != 1 {
                return Err(ApiError::bad_request(
                    "a movie simulates exactly one episode",
                ));
            }
            if body.season_number.is_some() {
                return Err(ApiError::bad_request(
                    "seasonNumber must be absent for a movie",
                ));
            }
        }
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown mediaType {other:?}"
            )));
        }
    }
    let Some(analyzer) = state.analyzers.get(&body.lang) else {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {:?}",
            body.lang
        )));
    };

    let fold_started = std::time::Instant::now();
    let deck = crate::routes::review_deck(&state, &user, &body.lang).await?;
    let fold_ms = fold_started.elapsed().as_millis();
    let episodes: Vec<savi_core::simulate::EpisodeCorpus> = body
        .episodes
        .iter()
        .map(|e| savi_core::simulate::EpisodeCorpus {
            episode_number: e.episode_number.max(0) as u32,
            runtime_minutes: e.runtime_minutes,
            token_count: e.token_count,
            speaking_ms: e.speaking_ms.max(0),
            lemma_counts: e
                .lemma_counts
                .iter()
                .map(|c| (c.lemma.clone(), c.count))
                .collect(),
        })
        .collect();
    let params = savi_core::simulate::SimParams {
        reviews_per_day: body.reviews_per_day.clamp(0.0, 500.0),
        view_minutes_per_day: body.view_minutes_per_day,
        watch_glossed: body.watch_glossed,
        gloss_threshold: gloss_threshold(&state, &user).await,
        now_ms: now_ms(),
        seed: sim_seed(&user, body.tmdb_id, body.season_number),
    };

    // Probable proper nouns from the CORPUS's own case evidence — the deck
    // heuristic below only knows words the user has captured, so without
    // this a season "teaches" its own cast list (character names were the
    // top off-list gains in the field). Same 80% bar as the deck heuristic,
    // over mid-cue occurrences only (cue-initial capitalization is just
    // Spanish orthography), with a floor of 3 sightings so a rare word seen
    // capitalized once or twice isn't condemned.
    let mut case_tallies: HashMap<&str, (u64, u64)> = HashMap::new();
    for episode in &body.episodes {
        for c in &episode.lemma_counts {
            let tally = case_tallies.entry(c.lemma.as_str()).or_default();
            tally.0 += u64::from(c.mid_cue_count);
            tally.1 += u64::from(c.mid_cue_upper);
        }
    }
    let corpus_names: std::collections::HashSet<String> = case_tallies
        .into_iter()
        .filter(|(_, (mid, upper))| {
            *mid >= 3 && *upper as f64 / *mid as f64 > 0.8
        })
        .map(|(lemma, _)| lemma.to_string())
        .collect();

    // CPU-bound double run off the async runtime.
    // SV-45: the reviewer's ranking needs the language, for the frequency-list
    // prior on word value.
    let sim_lang = body.lang.clone();
    let sim_started = std::time::Instant::now();
    let outcome = tokio::task::spawn_blocking(move || {
        savi_core::simulate::simulate_show(
            &deck.deck,
            &sim_lang,
            &episodes,
            &params,
            |lemma| {
                corpus_names.contains(lemma)
                    || savi_core::review::is_probable_proper_noun(
                        &deck.deck, lemma,
                    )
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("simulate task panicked: {e}")))?;
    let sim_ms = sim_started.elapsed().as_millis();

    let bands = crate::frequency::bands_for(&body.lang, analyzer.as_ref());
    let supersenses = crate::supersense::supersenses_for(&body.lang);
    let gains: Vec<crate::store::SimGainRow> = outcome
        .gained
        .iter()
        .map(|g| crate::store::SimGainRow {
            lemma: g.lemma.clone(),
            end_stability_days: g.end_stability_days,
            band: bands.and_then(|b| b.band_of(&g.lemma)).map(|b| b as i32),
            supersense: supersenses
                .and_then(|s| s.domain_of(&g.lemma))
                .map(str::to_string),
        })
        .collect();

    let gain_per_hour = if outcome.total_runtime_minutes > 0.0 {
        outcome.gained.len() as f64 / (outcome.total_runtime_minutes / 60.0)
    } else {
        0.0
    };
    let row = crate::store::ShowSimulationRow {
        id: uuid::Uuid::new_v4().to_string(),
        lang: body.lang.clone(),
        tmdb_id: body.tmdb_id,
        media_type: body.media_type.clone(),
        season_number: body.season_number,
        title,
        poster_url: body.poster_url.clone(),
        rating: body.rating,
        episode_count: body.episodes.len() as i32,
        total_runtime_minutes: outcome.total_runtime_minutes,
        known_ratio: outcome.known_ratio,
        gain_per_hour,
        gained_count: outcome.gained.len() as i32,
        seeded_count: outcome.seeded as i32,
        words_per_minute: outcome.words_per_minute,
        speaking_ms: outcome.speaking_ms,
        token_count: outcome.token_count as i64,
        reviews_per_day: body.reviews_per_day.clamp(0.0, 500.0),
        view_minutes_per_day: body.view_minutes_per_day,
        watch_glossed: body.watch_glossed,
        sim_days: outcome.sim_days as i32,
        created_at_ms: now_ms(),
    };
    let genres: Vec<String> = body
        .genres
        .iter()
        .map(|g| g.trim().to_string())
        .filter(|g| !g.is_empty())
        .take(10)
        .collect();
    let put_started = std::time::Instant::now();
    state
        .store
        .simulation_put(&user, row.clone(), &genres, &gains)
        .await
        .map_err(|e| {
            ApiError::internal(format!("simulation store write: {e}"))
        })?;
    // One ops line per simulation, so a slow stage is attributable from the
    // server log alone (a field report of "hung then 500" cost a diagnosis
    // round trip without this).
    savi_info!(
        "simulate: {} eps, deck fold {fold_ms}ms, sim {sim_ms}ms, store {}ms — \
             seeded {}, gained {}",
        body.episodes.len(),
        put_started.elapsed().as_millis(),
        outcome.seeded,
        outcome.gained.len(),
    );
    Ok(Json(detail_dto(row, genres, &gains, bands.is_some())))
}

/// Deterministic per-user-per-show seed, so a same-day re-run over unchanged
/// word data reproduces its result exactly (std's SipHash keys are fixed for
/// `DefaultHasher::new`, so this is stable across processes and builds of
/// the same std). `season_number` is `None` for a film (SV-48) — folded to
/// the plain `i32` sentinel `-1` (the same `COALESCE(season_number, -1)` the
/// store's identity index uses, 0020) rather than hashed as `Option<i32>`
/// directly: `Option::hash` writes a discriminant byte before the value, so
/// hashing the `Option` would have shifted the seed for every TV season
/// simulated before this change, breaking "a same-day re-run is
/// byte-identical" across the upgrade. Hashing the unwrapped sentinel
/// reproduces the exact pre-SV-48 seed for every `"tv"` row, and a movie
/// (`-1`) never collides with a real season (TMDB seasons are never
/// negative).
fn sim_seed(user: &str, tmdb_id: i64, season_number: Option<i32>) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (user, tmdb_id, season_number.unwrap_or(-1)).hash(&mut hasher);
    hasher.finish()
}

#[derive(Deserialize)]
pub struct SimulationsQuery {
    lang: String,
}

/// `GET /v2/shows/simulations?lang=` — the watchlist: summaries, newest
/// first. Distribution arrays are detail-only (fetched on row expand).
pub async fn get_simulations(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<SimulationsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let rows = state.store.simulations(&user, &q.lang).await?;
    let simulations: Vec<SimulationSummary> = rows
        .into_iter()
        .map(|(row, genres)| summary_dto(row, genres))
        .collect();
    Ok(Json(serde_json::json!({ "simulations": simulations })))
}

/// `GET /v2/shows/simulations/{id}` — full detail incl. the gained-lemma
/// distribution. 404 for an absent or foreign row.
pub async fn get_simulation(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<SimulationDetail>> {
    let Some((row, genres, mut gains)) =
        state.store.simulation_get(&user, &id).await?
    else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "no such simulation"));
    };
    let bands = state.analyzers.get(&row.lang).and_then(|analyzer| {
        crate::frequency::bands_for(&row.lang, analyzer.as_ref())
    });
    // Band data is derived from the current vendored list. Recompute it from
    // the stored lemma so rows created before a language gained frequency data
    // (or before a list correction) do not render every gain as off-list.
    if let Some(bands) = bands {
        for gain in &mut gains {
            gain.band = bands.band_of(&gain.lemma).map(|band| band as i32);
        }
    }
    Ok(Json(detail_dto(row, genres, &gains, bands.is_some())))
}

/// `DELETE /v2/shows/simulations/{id}` — remove one watchlist row (children
/// cascade). 404 for an absent or foreign row.
pub async fn delete_simulation(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if state.store.simulation_delete(&user, &id).await? {
        Ok(Json(serde_json::json!({ "ok": true })))
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "no such simulation"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_tmdb_tv_search_payload() {
        let body = serde_json::json!({
            "results": [
                { "id": 70523, "name": "Dark", "first_air_date": "2017-12-01",
                  "poster_path": "/dark.jpg" },
                { "name": "no id, skipped" }
            ]
        });
        let hits = parse_search(&body);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].tmdb_id, 70523);
        assert_eq!(hits[0].year, Some(2017));
    }

    #[test]
    fn parses_a_tmdb_show_detail() {
        let body = serde_json::json!({
            "id": 70523, "name": "Dark", "first_air_date": "2017-12-01",
            "poster_path": "/dark.jpg", "vote_average": 8.4,
            "genres": [{ "id": 18, "name": "Drama" },
                 { "id": 10765, "name": "Sci-Fi & Fantasy" }],
            "number_of_seasons": 3
        });
        let detail = parse_detail(&body).unwrap();
        assert_eq!(detail.rating, Some(8.4));
        assert_eq!(
            detail.genres,
            vec!["Drama".to_string(), "Sci-Fi & Fantasy".to_string()]
        );
        assert_eq!(detail.season_count, 3);
        // A zero vote_average means "unrated", not "rated 0".
        let unrated =
            serde_json::json!({ "id": 1, "name": "X", "vote_average": 0.0 });
        assert_eq!(parse_detail(&unrated).unwrap().rating, None);
    }

    #[test]
    fn parses_a_tmdb_season_with_missing_runtimes() {
        let body = serde_json::json!({
            "episodes": [
                { "episode_number": 1, "name": "Secrets", "runtime": 51 },
                { "episode_number": 2, "name": "Lies", "runtime": null }
            ]
        });
        let eps = parse_season(&body);
        assert_eq!(eps.len(), 2);
        assert_eq!(eps[0].runtime_minutes, Some(51.0));
        assert_eq!(eps[1].runtime_minutes, None);
    }

    #[test]
    fn parses_catalog_aliases_season_labels_and_episode_dates() {
        let body = serde_json::json!({
            "id": 123, "name": "Catalog Title", "original_name": "原題",
            "alternative_titles": {"results": [{"title": "Netflix Alias"},
                 {"iso_3166_1": "JP"}]},
            "seasons": [{"season_number": 3,
                 "name": "Forest Arc",
                 "episode_count": 11,
                 "air_date": "2024-04-01"}]
        });
        let show = parse_detail(&body).unwrap();
        assert_eq!(show.aliases, vec!["原題", "Netflix Alias"]);
        assert_eq!(show.seasons[0].season_number, 3);
        assert_eq!(show.seasons[0].name, "Forest Arc");
        assert_eq!(show.seasons[0].air_date.as_deref(), Some("2024-04-01"));
        let episodes = parse_season(&serde_json::json!({"episodes": [
            {"episode_number": 1,
                 "air_date": "2024-04-01"}, {"episode_number": 2,
                 "air_date": null}
        ]}));
        assert_eq!(episodes[0].air_date.as_deref(), Some("2024-04-01"));
        assert_eq!(episodes[1].air_date, None);
    }

    // ── movies (SV-48) ────────────────────────────────────────────────────

    #[test]
    fn parses_a_tmdb_movie_search_payload() {
        // Movie field names differ from TV: `title` not `name`,
        // `release_date` not `first_air_date`.
        let body = serde_json::json!({
            "results": [
                { "id": 1417,
                     "title": "Pan's Labyrinth",
                     "release_date": "2006-05-27",
                  "poster_path": "/pan.jpg" },
                { "title": "no id, skipped" }
            ]
        });
        let hits = parse_movie_search(&body);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].tmdb_id, 1417);
        assert_eq!(hits[0].title, "Pan's Labyrinth");
        assert_eq!(hits[0].year, Some(2006));
        assert_eq!(hits[0].poster_path, Some("/pan.jpg".to_string()));
    }

    #[test]
    fn parses_a_tmdb_movie_detail() {
        let body = serde_json::json!({
            "id": 1417,
                 "title": "Pan's Labyrinth",
                 "release_date": "2006-05-27",
            "poster_path": "/pan.jpg", "vote_average": 7.7, "runtime": 118,
            "genres": [
                { "id": 18, "name": "Drama" },
                { "id": 14, "name": "Fantasy" },
                { "id": 10752, "name": "War" }
            ]
        });
        let detail = parse_movie_detail(&body).unwrap();
        assert_eq!(detail.tmdb_id, 1417);
        assert_eq!(detail.title, "Pan's Labyrinth");
        assert_eq!(detail.year, Some(2006));
        assert_eq!(detail.poster_path, Some("/pan.jpg".to_string()));
        assert_eq!(detail.rating, Some(7.7));
        assert_eq!(
            detail.genres,
            vec![
                "Drama".to_string(),
                "Fantasy".to_string(),
                "War".to_string()
            ]
        );
        assert_eq!(detail.runtime_minutes, Some(118.0));
    }

    #[test]
    fn parses_a_tmdb_movie_detail_with_missing_runtime_and_poster() {
        // TMDB frequently omits both for less-cataloged films — the client,
        // not the server, substitutes an editable runtime default (same
        // posture as a missing episode runtime).
        let body = serde_json::json!({
            "id": 999, "title": "Obscure Film", "release_date": "2020-01-01",
            "vote_average": 0.0, "runtime": null,
            "genres": []
        });
        let detail = parse_movie_detail(&body).unwrap();
        assert_eq!(detail.runtime_minutes, None);
        assert_eq!(detail.poster_path, None);
        assert_eq!(
            detail.rating, None,
            "a zero vote_average means unrated, not rated 0"
        );
        assert!(detail.genres.is_empty());
    }

    #[test]
    fn media_meta_state_forwards_movie_search_and_detail_to_the_provider() {
        let fake = FakeShowMeta::new()
            .with_movie_hits(
                "pan",
                vec![ShowHit {
                    tmdb_id: 1417,
                    title: "Pan's Labyrinth".into(),
                    year: Some(2006),
                    poster_path: Some("/pan.jpg".into()),
                }],
            )
            .with_movie(MovieDetail {
                tmdb_id: 1417,
                title: "Pan's Labyrinth".into(),
                year: Some(2006),
                poster_path: Some("/pan.jpg".into()),
                rating: Some(7.7),
                genres: vec!["Drama".into(), "Fantasy".into()],
                runtime_minutes: Some(118.0),
            });
        let state = MediaMetaState::from_parts("tok", Arc::new(fake));

        let hits = state.search_movie("pan").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].tmdb_id, 1417);
        assert_eq!(hits[0].title, "Pan's Labyrinth");

        let detail = state.movie_detail(1417).unwrap();
        assert_eq!(detail.title, "Pan's Labyrinth");
        assert_eq!(detail.runtime_minutes, Some(118.0));

        // An un-scripted id is a clean NotFound, not a panic — same contract
        // as show_detail/season.
        assert!(matches!(state.movie_detail(999), Err(MetaError::NotFound)));

        // Movie hits are stored separately from TV hits under the same query
        // string — no cross-contamination between the two searches.
        assert!(
            state.search_tv("pan").unwrap().is_empty(),
            "movie search results must not leak into TV search"
        );
    }

    // ── sim_seed (SV-48 regression: Option<i32> vs. plain i32) ─────────────

    #[test]
    fn sim_seed_matches_the_pre_sv48_seed_for_a_tv_season() {
        // Before SV-48, sim_seed hashed a plain `i32` season_number
        // directly. If it now hashed `Option<i32>` as-is instead of the
        // unwrapped sentinel, every TV simulation from before this change
        // would get a DIFFERENT seed on its next re-run — Option::hash
        // writes a discriminant byte ahead of the value, so `Some(1).hash()`
        // != `1.hash()`. That would silently break "a same-day re-run over
        // unchanged data is byte-identical" for every pre-existing season.
        fn old_seed(user: &str, tmdb_id: i64, season_number: i32) -> u64 {
            use std::hash::{Hash, Hasher};
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            (user, tmdb_id, season_number).hash(&mut hasher);
            hasher.finish()
        }
        assert_eq!(
            sim_seed("leon", 70523, Some(1)),
            old_seed("leon", 70523, 1)
        );
        assert_eq!(
            sim_seed("leon", 70523, Some(0)),
            old_seed("leon", 70523, 0)
        );
    }

    #[test]
    fn sim_seed_for_a_movie_never_collides_with_a_real_tv_season() {
        // A movie's `None` folds to the sentinel `-1` — the same
        // `COALESCE(season_number, -1)` the store's identity index uses
        // (0020) — which is safe because TMDB season numbers are never
        // negative, so it can't collide with any real season's seed for the
        // same (user, tmdbId).
        let movie_seed = sim_seed("leon", 1417, None);
        for season in [0, 1, 2, 3, 10] {
            assert_ne!(movie_seed, sim_seed("leon", 1417, Some(season)));
        }
    }
}
