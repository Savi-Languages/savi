use super::*;

/// A take id is a single safe path component (e.g. `take-0001`).
fn valid_take_id(take_id: &str) -> bool {
    !take_id.is_empty()
        && take_id.len() <= 64
        && take_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Resolve the take store backing a deliverable id (`<show>/<episode>`).
fn find_store(
    state: &AppState,
    id: &str,
) -> Result<episode_store::EpisodeStore, ApiError> {
    if !valid_id(id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    episode_store::EpisodeStore::find_by_library_id(
        &state.config.library_dir,
        id,
    )?
    .ok_or_else(|| {
        ApiError::not_found(format!("episode '{id}' has no take store"))
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakeView {
    take_id: String,
    pub(super) created_at_ms: i64,
    pub(super) duration_ms: i64,
    covered_ranges: Vec<(i64, i64)>,
    pub(super) enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakesResponse {
    pub(super) library_id: String,
    /// Furthest media-time any take reaches — the natural width for a
    /// coverage bar in the dashboard.
    episode_max_ms: i64,
    pub(super) takes: Vec<TakeView>,
}

/// List an episode's takes (priority order) with coverage + enabled state.
pub(super) async fn get_takes(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<TakesResponse>, ApiError> {
    let store = find_store(&state, &id)?;
    let takes = store.takes()?;
    let episode_max_ms = takes.iter().map(|t| t.duration_ms).max().unwrap_or(0);
    let views = takes
        .into_iter()
        .map(|t| TakeView {
            take_id: t.take_id,
            created_at_ms: t.created_at_ms,
            duration_ms: t.duration_ms,
            covered_ranges: t.covered_ranges,
            enabled: t.enabled,
        })
        .collect();
    Ok(Json(TakesResponse {
        library_id: store.library_id().to_string(),
        episode_max_ms,
        takes: views,
    }))
}

/// Serve one take's media-time-true audio (Range-aware, like episode audio)
/// so the dashboard can preview a take before choosing.
pub(super) async fn get_take_audio(
    State(state): State<Arc<AppState>>,
    Path((id, take_id)): Path<(String, String)>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_take_id(&take_id) {
        return Err(ApiError::bad_request("invalid take id"));
    }
    let store = find_store(&state, &id)?;
    let path = store.take_audio_path(&take_id);
    if !path.exists() {
        return Err(ApiError::not_found(format!("take '{take_id}' not found")));
    }
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve take audio: {e}")))?;
    Ok(res.into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SelectTakesBody {
    /// New priority order (permutation of the existing take ids); index 0
    /// wins overlaps.
    order: Option<Vec<String>>,
    /// Per-take enable flags to apply.
    pub(super) enabled: Option<HashMap<String, bool>>,
}

/// Apply a selection (reorder + enable/disable), then rebuild the condensed
/// deliverable. Rejected if it would leave no enabled take.
pub(super) async fn post_select_takes(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<SelectTakesBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let store = find_store(&state, &id)?;
    mutate_and_rebuild(store, state.config.library_dir.clone(), move |store| {
        if let Some(order) = body.order {
            store.set_order(order)?;
        }
        if let Some(enabled) = body.enabled {
            for (take_id, on) in enabled {
                store.set_enabled(&take_id, on)?;
            }
        }
        if !store.takes()?.iter().any(|t| t.enabled) {
            return Err(ApiError::bad_request(
                "at least one take must stay enabled",
            ));
        }
        Ok(())
    })
    .await
}

/// Delete a take, then rebuild. Refuses to remove the only take, or the last
/// enabled take.
pub(super) async fn delete_take(
    State(state): State<Arc<AppState>>,
    Path((id, take_id)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_take_id(&take_id) {
        return Err(ApiError::bad_request("invalid take id"));
    }
    let store = find_store(&state, &id)?;
    mutate_and_rebuild(store, state.config.library_dir.clone(), move |store| {
        // Counted from the record as re-read under the lock, not from the one
        // the handler saw: a finish that landed in between adds a take, and
        // "this is the only one" must not be decided from a stale list.
        let remaining: Vec<_> = store
            .takes()?
            .into_iter()
            .filter(|t| t.take_id != take_id)
            .collect();
        if remaining.is_empty() {
            return Err(ApiError::bad_request("can't delete the only take"));
        }
        if !remaining.iter().any(|t| t.enabled) {
            return Err(ApiError::bad_request(
                "enable another take before deleting the last enabled one",
            ));
        }
        store.delete_take(&take_id)?;
        Ok(())
    })
    .await
}

/// The closure `mutate_and_rebuild` takes, named so its bound fits on a line.
/// A blanket impl rather than an alias, because `trait_alias` is unstable.
trait Mutation:
    FnOnce(&mut episode_store::EpisodeStore) -> Result<(), ApiError>
    + Send
    + 'static
{
}

impl<T> Mutation for T where
    T: FnOnce(&mut episode_store::EpisodeStore) -> Result<(), ApiError>
        + Send
        + 'static
{
}

/// Apply a dashboard edit to a take store and rebuild the deliverable — off
/// the request thread, and both under the store's lock.
///
/// `store` is used only to address the store; the record `mutate` sees is
/// RE-READ from disk once the lock is held. That matters because a finish of
/// the same episode can land between the handler's `find_store` and this
/// call — a finish runs detached and outlives its capture session by the
/// length of a condense — and a reorder written from the earlier snapshot
/// would drop the take it appended. See [`episode_store::store_lock`].
async fn mutate_and_rebuild(
    store: episode_store::EpisodeStore,
    library: PathBuf,
    mutate: impl Mutation,
) -> Result<Json<serde_json::Value>, ApiError> {
    let capture_id = store.capture_id().to_string();
    let out = tokio::task::spawn_blocking(
        move || -> Result<condense::CondenseOutput, ApiError> {
            let lock = episode_store::store_lock(&capture_id);
            let _serialized = lock.lock();
            let mut store =
                episode_store::EpisodeStore::open(&library, &capture_id)?
                    .ok_or_else(|| {
                        ApiError::not_found(format!(
                            "no take store for '{capture_id}'"
                        ))
                    })?;
            mutate(&mut store)?;
            Ok(episode_store::rebuild_deliverable(&store, &library)?)
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("rebuild task: {e}")))??;
    Ok(Json(serde_json::json!({
        "ok": true,
        "totalLines": out.total_lines,
        "keptDurationMs": out.kept_duration_ms,
    })))
}

// ── Anki ─────────────────────────────────────────────────────────────────
