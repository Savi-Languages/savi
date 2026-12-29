use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RestoreBody {
    /// The sidecar file's exact text (written verbatim after validation).
    sidecar_json: String,
    /// The condensed `.m4a`, base64 (standard).
    audio_base64: String,
    /// Optional recap reel, base64.
    recap_base64: Option<String>,
    subtitles_base64: Option<String>,
}

/// `POST /v2/episodes/{id}/restore` — write a Drive-synced episode back onto
/// local disk. The inverse of `DELETE /v2/episodes/{id}`: recreates the
/// deliverable (`<id>.m4a` + `.sidecar.json`, and `.recap.m4a` if provided) so
/// the library survives a Drive disconnect. Restored episodes have no take
/// store (the takes were deleted at upload) — they behave like a flat ingest.
pub(super) async fn post_restore(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<RestoreBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    // Validate the sidecar parses (so we never write a corrupt library file),
    // but keep the exact bytes.
    serde_json::from_str::<Sidecar>(&body.sidecar_json)
        .map_err(|e| ApiError::bad_request(format!("invalid sidecar: {e}")))?;
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let audio = b64
        .decode(body.audio_base64.as_bytes())
        .map_err(|_| ApiError::bad_request("audio is not valid base64"))?;
    let recap =
        match body.recap_base64.as_deref() {
            Some(r) => Some(b64.decode(r.as_bytes()).map_err(|_| {
                ApiError::bad_request("recap is not valid base64")
            })?),
            None => None,
        };

    let subtitles = body
        .subtitles_base64
        .as_deref()
        .map(|raw| {
            b64.decode(raw.as_bytes()).map_err(|_| {
                ApiError::bad_request("subtitles are not valid base64")
            })
        })
        .transpose()?;
    let restored_subtitles = subtitles.is_some();
    let audio_path = state.audio_path(&id);
    let sidecar_path = state.sidecar_path(&id);
    let recap_path = state.recap_audio_path(&id);
    let subtitles_path =
        episode_store::restored_subtitles_path(&state.config.library_dir, &id);
    let library = state.config.library_dir.clone();
    let state_id = id.clone();
    tokio::task::spawn_blocking(move || {
        with_recording_writer(&library, &state_id, owner.as_deref(), |store| {
            if store.is_some() {
                return Err(ApiError::conflict(
                    "restore would replace a local take store",
                ));
            }
            let directory = audio_path.parent().ok_or_else(|| {
                ApiError::internal("restore path has no parent")
            })?;
            let revision =
                episode_store::restore_revision_path(&library, &state_id);
            restore_flat_files(
                directory,
                &revision,
                [
                    (audio_path.as_path(), Some(audio.as_slice())),
                    (recap_path.as_path(), recap.as_deref()),
                    (subtitles_path.as_path(), subtitles.as_deref()),
                    (
                        sidecar_path.as_path(),
                        Some(body.sidecar_json.as_bytes()),
                    ),
                ],
            )
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("restore task: {e}")))??;

    Ok(Json(serde_json::json!({
        "ok": true, "episodeId": id, "restoredSubtitles": restored_subtitles,
    })))
}

pub(super) fn read_restore_revision(
    library: &std::path::Path,
    id: &str,
) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(episode_store::restore_revision_path(
        library, id,
    )) {
        Ok(revision) => Ok(Some(revision)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn restore_flat_files(
    directory: &std::path::Path,
    revision: &std::path::Path,
    artifacts: [(&std::path::Path, Option<&[u8]>); 4],
) -> Result<(), ApiError> {
    use std::io::{ErrorKind, Write};
    let failure =
        |e: std::io::Error| ApiError::internal(format!("restore write: {e}"));
    let conflict =
        || ApiError::conflict("restore would replace local episode files");
    std::fs::create_dir_all(directory).map_err(failure)?;

    let mut staged = Vec::new();
    for (path, content) in artifacts {
        let Some(content) = content else { continue };
        match std::fs::File::open(path) {
            Ok(file) => {
                if !restore_file_matches(file, content).map_err(failure)? {
                    return Err(conflict());
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let mut file = tempfile::NamedTempFile::new_in(directory)
                    .map_err(failure)?;
                file.write_all(content).map_err(failure)?;
                staged.push((path, file));
            }
            Err(e) => return Err(failure(e)),
        }
    }

    // Publish the sidecar last so a partial restore is not listed.
    for (path, file) in staged {
        file.persist_noclobber(path)
            .map_err(|e| match e.error.kind() {
                ErrorKind::AlreadyExists => conflict(),
                _ => failure(e.error),
            })?;
    }
    // Refresh even on an identical retry: an older sync ACK can hold all
    // the same file hashes while waiting behind this restore's store lock.
    let mut file =
        tempfile::NamedTempFile::new_in(directory).map_err(failure)?;
    write!(file, "{}", uuid::Uuid::new_v4()).map_err(failure)?;
    file.persist(revision).map_err(|e| failure(e.error))?;
    Ok(())
}

fn restore_file_matches(
    mut file: std::fs::File,
    content: &[u8],
) -> std::io::Result<bool> {
    use std::io::Read;
    if file.metadata()?.len() != content.len() as u64 {
        return Ok(false);
    }
    let mut buffer = [0; 64 * 1024];
    for chunk in content.chunks(buffer.len()) {
        let bytes = &mut buffer[..chunk.len()];
        file.read_exact(bytes)?;
        if bytes != chunk {
            return Ok(false);
        }
    }
    Ok(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakeImportBody {
    /// The synced sidecar's exact JSON (carries the span map).
    sidecar_json: String,
    /// The synced condensed `.m4a`, base64 (standard).
    audio_base64: String,
    /// The remote audio file's MD5 — the idempotency key for re-imports.
    source_md5: String,
    /// Wall-clock time of the remote copy (take ordering display); now if
    /// absent.
    pub(super) created_at_ms: Option<i64>,
    pub(super) sync_version: Option<String>,
}

/// `POST /v2/episodes/{id}/takes/import` — merge a synced (cloud) deliverable
/// back into the local take store.
///
/// The audio-sync client calls this when the cloud's audio differs from the
/// local build — i.e. a previous watch session was uploaded and its local
/// artifacts deleted, and a NEW capture of the same episode now exists. The
/// condensed audio is reconstructed into a media-time-true take via the
/// sidecar's span map ([`episode_store::reconstruct_media_true`]), appended at
/// LOWEST priority (local audio wins overlaps; the import fills the gaps), and
/// the deliverable is rebuilt — so coverage only ever EXPANDS across sessions
/// and devices, and watching half an episode per day converges on the full
/// episode. Idempotent on `sourceMd5`; 409 while a capture session is open.
pub(super) async fn post_take_import(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<TakeImportBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let library = state.config.library_dir.clone();
    let Some(store) =
        episode_store::EpisodeStore::find_by_library_id(&library, &id)?
    else {
        return Err(ApiError::not_found(format!(
            "no take store for episode '{id}'"
        )));
    };
    if capture::CaptureManager::global(&library).is_active(store.capture_id()) {
        return Err(ApiError::conflict(format!(
            "capture in progress for '{id}'"
        )));
    }
    if store.has_import(&body.source_md5)? {
        return Ok(Json(
            serde_json::json!({ "ok": true, "alreadyImported": true }),
        ));
    }
    let sidecar = serde_json::from_str::<Sidecar>(&body.sidecar_json)
        .map_err(|e| ApiError::bad_request(format!("invalid sidecar: {e}")))?;
    use base64::Engine as _;
    let audio = base64::engine::general_purpose::STANDARD
        .decode(body.audio_base64.as_bytes())
        .map_err(|_| ApiError::bad_request("audio is not valid base64"))?;
    let created_at_ms =
        body.created_at_ms.unwrap_or_else(episode_store::now_ms);
    let source_md5 = body.source_md5.clone();

    let lock_key = store.capture_id().to_string();
    let imported = tokio::task::spawn_blocking(
        move || -> Result<Option<(String, Vec<(i64, i64)>)>, ApiError> {
            // Appending the imported take and rebuilding is one read-modify-
            // write of the store, so it takes the store's lock like a finish
            // does — the 409 above only rules out a capture session that is
            // still OPEN, and a finish outlives its session by the length of a
            // condense. See `episode_store::store_lock`.
            let lock = episode_store::store_lock(&lock_key);
            let _serialized = lock.lock();
            let Some(mut store) =
                episode_store::EpisodeStore::open(&library, &lock_key)?
            else {
                return Err(ApiError::not_found(format!(
                    "take store '{lock_key}' disappeared while importing"
                )));
            };
            require_recording_writer(Some(&store), owner.as_deref())?;
            if let Some(expected) = body.sync_version.as_deref() {
                let current = build_sync_manifest(
                    &state,
                    id.clone(),
                    Some(&store),
                    owner.as_deref(),
                )?;
                if current.sync_version.as_deref() != Some(expected)
                    || lock.pending_finishes() > 0
                {
                    return Err(ApiError::conflict(
                        "Recording changed during sync",
                    ));
                }
            }
            if store.has_import(&source_md5)? {
                return Ok(None);
            }
            let scratch =
                library.join(format!(".import-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&scratch)
                .map_err(capture::CaptureError::from)?;
            let result = (|| -> Result<_, capture::CaptureError> {
                let condensed = scratch.join("condensed.m4a");
                std::fs::write(&condensed, &audio)?;
                let take = scratch.join("take.m4a");
                let covered = episode_store::reconstruct_media_true(
                    &sidecar, &condensed, &take,
                )?;
                let take_id = store.add_imported_take(
                    &take,
                    covered.clone(),
                    created_at_ms,
                    &source_md5,
                )?;
                episode_store::rebuild_deliverable(&store, &library)?;
                Ok(Some((take_id, covered)))
            })();
            let _ = std::fs::remove_dir_all(&scratch);
            result.map_err(ApiError::from)
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("import task: {e}")))??;

    let Some((take_id, covered)) = imported else {
        return Ok(Json(
            serde_json::json!({ "ok": true, "alreadyImported": true }),
        ));
    };
    let covered_ms: i64 = covered.iter().map(|(a, b)| b - a).sum();
    Ok(Json(serde_json::json!({
        "ok": true,
        "alreadyImported": false,
        "takeId": take_id,
        "coveredMs": covered_ms,
    })))
}

// ── Events ───────────────────────────────────────────────────────────────
