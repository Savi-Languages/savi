use super::*;

/// `DELETE /v2/episodes/{id}` — the audio-sync ack: the client verified every
/// uploaded checksum against Drive, so local artifacts go (deliverable,
/// sidecar, recap, and — see below — usually the take store). 409 while a
/// capture session is open for this episode. Deliberately
/// destructive-by-contract: after this, the user's Drive holds the only copy.
///
/// `?force=true` additionally discards a MULTI-TAKE store, which the sync loop
/// must never do — see the guard below. An explicit user-initiated delete sets
/// it, because the user asked for the episode to be gone.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeleteEpisodeQuery {
    #[serde(default)]
    force: bool,
    pub(super) sync_version: Option<String>,
}

pub(super) async fn delete_episode(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Query(q): Query<DeleteEpisodeQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    delete_checked(state, id, q.force, owner, q.sync_version, None, || {}).await
}

// A separate route makes older daemons fail closed on a sync ack.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncAck {
    pub(super) sync_version: Option<String>,
    pub(super) capture_id: Option<String>,
    pub(super) restore_revision: Option<String>,
    pub(super) files: serde_json::Value,
}

pub(super) async fn delete_synced_episode(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(ack): Json<SyncAck>,
) -> Result<Json<serde_json::Value>, ApiError> {
    delete_checked(
        state,
        id,
        false,
        owner,
        ack.sync_version.clone(),
        Some(ack),
        || {},
    )
    .await
}

pub(super) async fn delete_checked(
    state: Arc<AppState>,
    id: String,
    force: bool,
    owner: Option<String>,
    sync_version: Option<String>,
    ack: Option<SyncAck>,
    before_mutation: impl FnOnce() + Send + 'static,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let library = state.config.library_dir.clone();
    let deleted = tokio::task::spawn_blocking(
        move || -> Result<Vec<String>, ApiError> {
            let discovered =
                episode_store::EpisodeStore::find_by_library_id(&library, &id)?;
            let lock = episode_store::recording_lock(
                &library,
                &id,
                discovered
                    .as_ref()
                    .map(episode_store::EpisodeStore::capture_id),
            );
            let _serialized = lock.lock();
            let store =
                episode_store::EpisodeStore::find_by_library_id(&library, &id)?;
            if store.as_ref().map(|s| s.capture_id())
                != discovered.as_ref().map(|s| s.capture_id())
            {
                return Err(ApiError::conflict(
                    "Recording changed during sync",
                ));
            }
            let manager = capture::CaptureManager::global(&library);
            let busy = || {
                ApiError::conflict(format!("capture in progress for '{id}'"))
            };
            let capture_key =
                store.as_ref().map(|s| s.capture_id()).unwrap_or(&id);
            let capture_lock = episode_store::store_lock(capture_key);
            if manager.is_active(capture_key)
                || capture_lock.pending_finishes() != 0
            {
                return Err(busy());
            }
            if let Some(s) = &store {
                // A store holding a DISABLED take is not recoverable from the
                // cloud.
                //
                // What syncs to Drive is the deliverable, rebuilt from the
                // ENABLED takes. For a fully-enabled store the deliverable
                // therefore already contains everything audible, and reclaiming
                // costs only the ability to re-cut later — a trade the founder
                // took deliberately (0.44.8) to get the space back, since
                // NOTHING was being reclaimed: every episode in a real library
                // had drifted past one take.
                //
                // A disabled take is different in kind. It is a decision that
                // exists nowhere else — the deliverable is precisely the
                // version WITHOUT it, so the cloud cannot answer what was
                // excluded or let the user undo it. That is the case 0.32.1 was
                // really protecting: the founder opened a two-take episode's
                // takes view, reordered, and the rebuild answered 404 because
                // the sync loop had removed the store underneath them.
                //
                // `?force=true` remains the deliberate override, used by the
                // user's own delete button.
                if !force {
                    let takes = s.takes().map_err(|_| {
                        ApiError::conflict("episode take record is unreadable")
                    })?;
                    if takes.iter().any(|take| !take.enabled) {
                        return Err(ApiError::conflict(format!(
                            "'{id}' has a disabled take missing from Drive"
                        )));
                    }
                }
            }
            if store.is_none()
                && !library.join(format!("{id}.sidecar.json")).exists()
                && !library.join(format!("{id}.m4a")).exists()
            {
                return Err(ApiError::not_found(format!(
                    "episode '{id}' not found"
                )));
            }
            let restored =
                episode_store::restored_subtitles_path(&library, &id);
            let verified =
                !force && (sync_version.is_some() || state.outbox.embedded());
            let manifest = if verified || ack.is_some() {
                let manifest = build_sync_manifest(
                    &state,
                    id.clone(),
                    store.as_ref(),
                    owner.as_deref(),
                )?;
                if (verified
                    && (sync_version.is_none()
                        || manifest.sync_version != sync_version))
                    || manifest.capturing
                    || !manifest.files.iter().any(|f| f.kind == "audio")
                    || !manifest.files.iter().any(|f| f.kind == "sidecar")
                {
                    return Err(ApiError::conflict(
                        "Recording changed during sync",
                    ));
                }
                Some(manifest)
            } else {
                None
            };
            if !force {
                if manifest.is_none()
                    && read_restore_revision(&library, &id)
                        .map_err(|e| {
                            ApiError::internal(format!("restore revision: {e}"))
                        })?
                        .is_some()
                {
                    return Err(ApiError::conflict("episode restore changed"));
                }
                let alternate = match &store {
                    Some(s) => {
                        s.has_alternate_subtitles()? || restored.exists()
                    }
                    None => {
                        ack.is_none()
                            && sync_version.is_none()
                            && restored.exists()
                    }
                };
                if alternate {
                    return Err(ApiError::conflict(
                        "episode has unacknowledged subtitles",
                    ));
                }
            }
            // Compare under the same store lock as deletion. A rebuild
            // may have finished while Drive was accepting the upload.
            if let (Some(ack), Some(manifest)) = (ack, manifest) {
                if manifest.capture_id != ack.capture_id
                    || manifest.restore_revision != ack.restore_revision
                    || serde_json::json!(manifest.files) != ack.files
                {
                    return Err(ApiError::conflict("episode files changed"));
                }
            }
            before_mutation();
            // Hashing may have taken long enough for a new capture to start.
            manager
                .while_inactive(capture_key, || {
                    if capture_lock.pending_finishes() != 0 {
                        return Err(busy());
                    }
                    episode_store::delete_episode_artifacts_unlocked(
                        &library, &id,
                    )
                    .map_err(ApiError::from)
                })
                .ok_or_else(busy)?
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("delete task: {e}")))??;
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}

pub(super) fn require_recording_writer(
    store: Option<&episode_store::EpisodeStore>,
    owner: Option<&str>,
) -> Result<(), ApiError> {
    if store
        .and_then(episode_store::EpisodeStore::sync_owner)
        .is_some_and(|expected| Some(expected) != owner)
    {
        return Err(ApiError::conflict(
            "This local recording belongs to another sync account",
        ));
    }
    Ok(())
}

pub(super) fn with_recording_writer<T, F>(
    library: &std::path::Path,
    id: &str,
    owner: Option<&str>,
    write: F,
) -> Result<T, ApiError>
where
    F: FnOnce(Option<&episode_store::EpisodeStore>) -> Result<T, ApiError>,
{
    let discovered =
        episode_store::EpisodeStore::find_by_library_id(library, id)?;
    let capture_id = discovered
        .as_ref()
        .map(episode_store::EpisodeStore::capture_id);
    let lock = episode_store::recording_lock(library, id, capture_id);
    let _serialized = lock.lock();
    let current = episode_store::EpisodeStore::find_by_library_id(library, id)?;
    if current
        .as_ref()
        .map(episode_store::EpisodeStore::capture_id)
        != capture_id
    {
        return Err(ApiError::conflict("Local recording changed"));
    }
    require_recording_writer(current.as_ref(), owner)?;
    write(current.as_ref())
}
