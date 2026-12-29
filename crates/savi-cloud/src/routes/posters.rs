use super::{
    now_ms, savi_warn, ApiError, ApiResult, AppState, Arc, AuthUser,
    Deserialize, Json, PosterRow, Query, Serialize, State,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PosterQuery {
    /// Stable grouping key — "netflix:80209013", or "name:<lowercased title>"
    /// for a show with no platform id. The CACHE key.
    show_key: String,
    /// What to search TMDB for. The client sends its already-cleaned display
    /// label: `episodeDisplay.cleanTitle` strips SxxEyy, [CC], .nfimsc and the
    /// Netflix track-label tail, and display naming is the client's job.
    title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PosterResponse {
    /// Ready-to-use CDN URL, or null when nothing matched. A URL, never bytes
    /// — the browser fetches from TMDB's CDN and Savi stays out of the media
    /// path.
    poster_url: Option<String>,
    backdrop_url: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    /// TMDB's id for the match — the join key between a library show and the
    /// show-selector's simulations (SV-30's dynamic speech-speed threshold).
    tmdb_id: Option<i64>,
}

/// TMDB's public image CDN. `w500` is the smallest width that still looks
/// sharp on a 2:3 grid tile at 2x.
const TMDB_IMAGE_BASE: &str = "https://image.tmdb.org/t/p/w500";

/// `GET /v2/posters` — cached show artwork for the Re-listen grid.
///
/// Answers `501` when no TMDB token is configured, exactly like the `/v2/ai`
/// and `/v2/drive` routes; the client then falls back to its generated tile,
/// which is why that tile was built first.
pub async fn get_posters(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Query(q): Query<PosterQuery>,
) -> ApiResult<Json<PosterResponse>> {
    let Some(posters) = state.posters.clone() else {
        return Err(ApiError::not_implemented(
            "poster lookup is not configured",
        ));
    };
    if q.show_key.trim().is_empty() || q.title.trim().is_empty() {
        return Err(ApiError::bad_request("showKey and title are required"));
    }

    let now = now_ms();
    if let Some(row) = state.store.poster_get(&q.show_key).await? {
        // A cached MISS is only trustworthy for the title it was searched
        // with. Show names arrive late and improve — the capture may have
        // stored a sanitized folder before the extension read the real display
        // name — so a DIFFERENT title is new information and gets a fresh
        // lookup rather than waiting out the 7-day miss TTL. Without this, a
        // show that missed once stayed blank for a week even after its name
        // was fixed.
        let same_title =
            row.title.as_deref().map(str::trim).unwrap_or("") == q.title.trim();
        if row.is_fresh(now) && (!row.miss || same_title) {
            return Ok(Json(to_response(&row)));
        }
    }

    // Blocking HTTP off the async runtime, same as the AI routes.
    let title = q.title.clone();
    let found = tokio::task::spawn_blocking(move || posters.search(&title))
        .await
        .map_err(|e| ApiError::internal(format!("poster task: {e}")))?;

    let row = match found {
        Ok(Some(m)) => PosterRow {
            show_key: q.show_key.clone(),
            title: m.title,
            year: m.year,
            poster_path: m.poster_path,
            backdrop_path: m.backdrop_path,
            tmdb_id: Some(m.tmdb_id),
            tmdb_kind: Some(m.kind.to_string()),
            miss: false,
            fetched_at_ms: now,
        },
        Ok(None) => PosterRow {
            show_key: q.show_key.clone(),
            title: Some(q.title.clone()),
            year: None,
            poster_path: None,
            backdrop_path: None,
            tmdb_id: None,
            tmdb_kind: None,
            // Cache the miss: otherwise an unmatched show re-queries TMDB on
            // every render of the grid, forever.
            miss: true,
            fetched_at_ms: now,
        },
        Err(e) => {
            // An upstream failure is NOT a miss — caching it would suppress
            // retries for a week over a transient blip. Answer "no artwork"
            // and leave the cache untouched so the next render tries again.
            savi_warn!("posters: lookup failed for {}: {e}", q.show_key);
            return Ok(Json(PosterResponse {
                poster_url: None,
                backdrop_url: None,
                title: None,
                year: None,
                tmdb_id: None,
            }));
        }
    };

    state.store.poster_put(row.clone()).await?;
    Ok(Json(to_response(&row)))
}

fn to_response(row: &PosterRow) -> PosterResponse {
    PosterResponse {
        poster_url: row
            .poster_path
            .as_deref()
            .map(|p| format!("{TMDB_IMAGE_BASE}{p}")),
        backdrop_url: row
            .backdrop_path
            .as_deref()
            .map(|p| format!("{TMDB_IMAGE_BASE}{p}")),
        title: row.title.clone(),
        year: row.year,
        tmdb_id: row.tmdb_id,
    }
}
