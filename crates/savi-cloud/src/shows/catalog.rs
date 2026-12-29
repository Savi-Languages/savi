use super::{
    cdn_url, ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize, Json,
    MetaError, Path, Query, SeasonMeta, Serialize, State, StatusCode,
    SEARCH_CAP,
};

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
