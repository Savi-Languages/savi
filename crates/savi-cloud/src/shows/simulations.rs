use super::{
    detail_dto, summary_dto, ApiError, ApiResult, AppState, Arc, AuthUser,
    Deserialize, Json, Path, Query, SimulationDetail, SimulationSummary, State,
    StatusCode,
};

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
