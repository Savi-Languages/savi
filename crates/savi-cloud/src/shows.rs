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
use crate::opensubs::{next_utc_midnight_ms, EpisodeQuery, FetchError};
use crate::AppState;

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
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpisodeMeta {
    pub episode_number: i32,
    pub name: Option<String>,
    /// TMDB frequently omits runtimes; the client substitutes an editable
    /// default rather than the server guessing.
    pub runtime_minutes: Option<f64>,
}

#[derive(Debug)]
pub enum MetaError {
    NotFound,
    Upstream(String),
}

pub trait ShowMetaProvider: Send + Sync {
    fn search_tv(&self, token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError>;
    fn show_detail(&self, token: &str, tmdb_id: i64) -> Result<ShowDetail, MetaError>;
    fn season(&self, token: &str, tmdb_id: i64, season_number: i32) -> Result<Vec<EpisodeMeta>, MetaError>;
}

/// Configured metadata lookup; `None` on `AppState` → the two `/v2/shows`
/// metadata routes answer 501 (same degradation as posters).
pub struct ShowMetaState {
    token: String,
    provider: Arc<dyn ShowMetaProvider>,
}

impl ShowMetaState {
    pub fn from_env() -> Option<Arc<Self>> {
        let token = std::env::var("TMDB_READ_TOKEN").ok().filter(|t| !t.trim().is_empty())?;
        eprintln!("shows: TMDB metadata configured");
        Some(Arc::new(Self { token, provider: Arc::new(UreqShowMeta) }))
    }

    /// Assemble from parts — the test seam.
    pub fn from_parts(token: &str, provider: Arc<dyn ShowMetaProvider>) -> Arc<Self> {
        Arc::new(Self { token: token.to_string(), provider })
    }

    fn search_tv(&self, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        self.provider.search_tv(&self.token, query)
    }

    fn show_detail(&self, tmdb_id: i64) -> Result<ShowDetail, MetaError> {
        self.provider.show_detail(&self.token, tmdb_id)
    }

    fn season(&self, tmdb_id: i64, season_number: i32) -> Result<Vec<EpisodeMeta>, MetaError> {
        self.provider.season(&self.token, tmdb_id, season_number)
    }
}

/// The real transport (blocking ureq; handlers wrap in `spawn_blocking`).
pub struct UreqShowMeta;

impl ShowMetaProvider for UreqShowMeta {
    fn search_tv(&self, token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/tv?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_search(&tmdb_get(token, &url)?))
    }

    fn show_detail(&self, token: &str, tmdb_id: i64) -> Result<ShowDetail, MetaError> {
        let body = tmdb_get(token, &format!("{TMDB_BASE}/tv/{tmdb_id}"))?;
        parse_detail(&body).ok_or(MetaError::NotFound)
    }

    fn season(&self, token: &str, tmdb_id: i64, season_number: i32) -> Result<Vec<EpisodeMeta>, MetaError> {
        let body = tmdb_get(token, &format!("{TMDB_BASE}/tv/{tmdb_id}/season/{season_number}"))?;
        let episodes = parse_season(&body);
        if episodes.is_empty() { Err(MetaError::NotFound) } else { Ok(episodes) }
    }
}

fn tmdb_get(token: &str, url: &str) -> Result<serde_json::Value, MetaError> {
    let resp = ureq::get(url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json")
        .timeout(REQUEST_TIMEOUT)
        .call();
    match resp {
        Ok(r) => r.into_json().map_err(|e| MetaError::Upstream(e.to_string())),
        Err(ureq::Error::Status(404, _)) => Err(MetaError::NotFound),
        Err(ureq::Error::Status(code, _)) => Err(MetaError::Upstream(format!("TMDB HTTP {code}"))),
        Err(e) => Err(MetaError::Upstream(e.to_string())),
    }
}

/// TMDB search payload → hits (TV field names: `name` / `first_air_date`).
pub fn parse_search(body: &serde_json::Value) -> Vec<ShowHit> {
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else { return Vec::new() };
    results
        .iter()
        .filter_map(|r| {
            Some(ShowHit {
                tmdb_id: r.get("id").and_then(|v| v.as_i64())?,
                title: r.get("name").and_then(|v| v.as_str())?.to_string(),
                year: year_of(r.get("first_air_date")),
                poster_path: r.get("poster_path").and_then(|v| v.as_str()).map(str::to_string),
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
        poster_path: body.get("poster_path").and_then(|v| v.as_str()).map(str::to_string),
        rating: body.get("vote_average").and_then(|v| v.as_f64()).filter(|r| *r > 0.0),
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
        season_count: body.get("number_of_seasons").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
    })
}

/// TMDB `/tv/{id}/season/{n}` payload → per-episode metadata.
pub fn parse_season(body: &serde_json::Value) -> Vec<EpisodeMeta> {
    let Some(episodes) = body.get("episodes").and_then(|v| v.as_array()) else { return Vec::new() };
    episodes
        .iter()
        .filter_map(|e| {
            Some(EpisodeMeta {
                episode_number: e.get("episode_number").and_then(|v| v.as_i64())? as i32,
                name: e.get("name").and_then(|v| v.as_str()).map(str::to_string),
                runtime_minutes: e.get("runtime").and_then(|v| v.as_f64()).filter(|r| *r > 0.0),
            })
        })
        .collect()
}

fn year_of(date: Option<&serde_json::Value>) -> Option<i32> {
    date.and_then(|v| v.as_str()).and_then(|d| d.get(0..4)).and_then(|y| y.parse().ok())
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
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

    pub fn with_season(mut self, tmdb_id: i64, season_number: i32, episodes: Vec<EpisodeMeta>) -> Self {
        self.seasons.insert((tmdb_id, season_number), episodes);
        self
    }
}

impl ShowMetaProvider for FakeShowMeta {
    fn search_tv(&self, _token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        Ok(self.hits.get(query).cloned().unwrap_or_default())
    }

    fn show_detail(&self, _token: &str, tmdb_id: i64) -> Result<ShowDetail, MetaError> {
        self.shows.get(&tmdb_id).cloned().ok_or(MetaError::NotFound)
    }

    fn season(&self, _token: &str, tmdb_id: i64, season_number: i32) -> Result<Vec<EpisodeMeta>, MetaError> {
        self.seasons.get(&(tmdb_id, season_number)).cloned().ok_or(MetaError::NotFound)
    }
}

// ── Handlers: metadata ───────────────────────────────────────────────────

fn meta_error(e: MetaError) -> ApiError {
    match e {
        MetaError::NotFound => ApiError::new(StatusCode::NOT_FOUND, "TMDB knows no such show/season"),
        MetaError::Upstream(message) => ApiError::bad_gateway(format!("TMDB: {message}")),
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
/// TV-only: a season selector has no meaning for films.
pub async fn get_shows_search(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let Some(shows) = state.shows.clone() else {
        return Err(ApiError::not_implemented("show search is not configured"));
    };
    let query = q.query.trim().to_string();
    if query.is_empty() {
        return Err(ApiError::bad_request("query is required"));
    }
    let hits = tokio::task::spawn_blocking(move || shows.search_tv(&query))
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
    let Some(shows) = state.shows.clone() else {
        return Err(ApiError::not_implemented("show metadata is not configured"));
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
        },
        season: SeasonDto {
            season_number,
            episodes: episodes
                .into_iter()
                .map(|e| EpisodeDto {
                    episode_number: e.episode_number,
                    name: e.name,
                    runtime_minutes: e.runtime_minutes,
                })
                .collect(),
        },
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaCount {
    pub lemma: String,
    pub count: u32,
}

/// Tokenize + lemmatize parsed cues into the per-episode payload. 501 when
/// no analyzer exists for `lang` (same rule as every Level-2 route).
fn process_lines(
    state: &AppState,
    lang: &str,
    episode_number: i32,
    lines: &[SubtitleLine],
    file_name: Option<String>,
) -> ApiResult<EpisodePayload> {
    let Some(analyzer) = state.analyzers.get(lang) else {
        return Err(ApiError::not_implemented(format!("no analyzer for language {lang:?}")));
    };
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, u32> = HashMap::new();
    let mut token_count: u64 = 0;
    for line in lines {
        token_count += line.text.split_whitespace().count() as u64;
        for token in analyzer.reportable_lemmas(&line.text) {
            match counts.get_mut(&token.lemma) {
                Some(n) => *n += 1,
                None => {
                    counts.insert(token.lemma.clone(), 1);
                    order.push(token.lemma);
                }
            }
        }
    }
    Ok(EpisodePayload {
        episode_number,
        lemma_counts: order
            .into_iter()
            .map(|lemma| {
                let count = counts[&lemma];
                LemmaCount { lemma, count }
            })
            .collect(),
        token_count,
        speaking_ms: speaking_time_ms(lines),
        cue_count: lines.len(),
        subtitle_file_name: file_name,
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
/// client (the staged pipeline's progress unit).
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
    // Analyzer check first: a missing language must not consume quota.
    if state.analyzers.get(&body.lang).is_none() {
        return Err(ApiError::not_implemented(format!("no analyzer for language {:?}", body.lang)));
    }
    let keys = state.store.api_keys(&user, Some("opensubtitles")).await?;
    if keys.is_empty() {
        return Err(ApiError::new(
            StatusCode::PRECONDITION_FAILED,
            "no OpenSubtitles API key — add one in Settings",
        ));
    }
    let now = now_ms();
    let usable: Vec<_> = keys.iter().filter(|k| k.exhausted_until_ms <= now).collect();
    if usable.is_empty() {
        return Err(all_keys_exhausted(&keys));
    }

    let query = EpisodeQuery {
        lang: body.lang.clone(),
        tmdb_id: body.tmdb_id,
        season_number: body.season_number,
        episode_number: body.episode_number,
    };
    for key in usable {
        let subs = state.subs.clone();
        let api_key = key.key_value.clone();
        let q = query.clone();
        let fetched = tokio::task::spawn_blocking(move || subs.fetch(&api_key, &q))
            .await
            .map_err(|e| ApiError::internal(format!("subtitle task: {e}")))?;
        match fetched {
            Ok(download) => {
                let lines = parse_subtitles(&download.content).map_err(|e| {
                    ApiError::bad_gateway(format!("OpenSubtitles sent an unparseable file: {e}"))
                })?;
                if lines.is_empty() {
                    return Err(ApiError::bad_gateway("OpenSubtitles file held no usable cues"));
                }
                return process_lines(
                    &state,
                    &body.lang,
                    body.episode_number,
                    &lines,
                    Some(download.file_name),
                )
                .map(Json);
            }
            Err(FetchError::NotFound) => {
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    "no subtitles on OpenSubtitles for this episode — upload a file instead",
                ));
            }
            Err(FetchError::Quota) => {
                // Park the key until the provider's reset, try the next one.
                state
                    .store
                    .api_key_mark_exhausted(&user, &key.id, next_utc_midnight_ms(now))
                    .await?;
                continue;
            }
            Err(FetchError::Upstream(message)) => {
                return Err(ApiError::bad_gateway(format!("OpenSubtitles: {message}")));
            }
        }
    }
    let keys = state.store.api_keys(&user, Some("opensubtitles")).await?;
    Err(all_keys_exhausted(&keys))
}

fn all_keys_exhausted(keys: &[crate::store::ApiKeyRow]) -> ApiError {
    let reset = keys.iter().map(|k| k.exhausted_until_ms).filter(|m| *m > 0).min().unwrap_or(0);
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!(
            "every OpenSubtitles key has hit its daily download quota — resets at UTC midnight \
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
}

/// Uploaded files can be generous; a season's simulate call is capped
/// separately.
pub const PARSE_BODY_LIMIT: usize = 4 * 1024 * 1024;

/// `POST /v2/shows/parse-subtitles` — the upload fallback: process a
/// user-supplied SRT/VTT file into the same per-episode payload the fetch
/// route returns.
pub async fn post_parse_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Json(body): Json<ParseSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    if body.content.len() > 2 * 1024 * 1024 {
        return Err(ApiError::bad_request("subtitle file too large (2 MB max)"));
    }
    let lines = parse_subtitles(&body.content)
        .map_err(|e| ApiError::bad_request(format!("could not parse subtitle file: {e}")))?;
    if lines.is_empty() {
        return Err(ApiError::bad_request("subtitle file held no usable cues"));
    }
    process_lines(&state, &body.lang, body.episode_number, &lines, body.file_name).map(Json)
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
            "genres": [{ "id": 18, "name": "Drama" }, { "id": 10765, "name": "Sci-Fi & Fantasy" }],
            "number_of_seasons": 3
        });
        let detail = parse_detail(&body).unwrap();
        assert_eq!(detail.rating, Some(8.4));
        assert_eq!(detail.genres, vec!["Drama".to_string(), "Sci-Fi & Fantasy".to_string()]);
        assert_eq!(detail.season_count, 3);
        // A zero vote_average means "unrated", not "rated 0".
        let unrated = serde_json::json!({ "id": 1, "name": "X", "vote_average": 0.0 });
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
}
