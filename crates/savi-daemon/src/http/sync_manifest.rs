use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncFileEntry {
    /// `audio` | `sidecar` | `subtitles` | `recap`.
    pub(super) kind: &'static str,
    size: u64,
    /// Lowercase hex MD5 — Drive reports the same (`md5Checksum`), so the
    /// client can verify the whole disk→webview→Drive chain byte-for-byte
    /// before asking the daemon to delete.
    pub(super) md5: String,
    sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncManifest {
    pub(super) episode_id: String,
    /// The durable identity Drive files are keyed on (never recycled, unlike
    /// the episode id). `None` for legacy flat ingests without a take store —
    /// the client substitutes `ingest:<episodeId>`.
    pub(super) capture_id: Option<String>,
    drive_sync_eligible: bool,
    pub(super) sync_version: Option<String>,
    pub(super) lang: Option<String>,
    pub(super) title: Option<String>,
    /// A capture session is open right now — don't sync.
    pub(super) capturing: bool,
    /// Newest take's wall-clock time — the client's quiescence signal.
    last_take_at_ms: Option<i64>,
    subtitles_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) restore_revision: Option<String>,
    pub(super) files: Vec<SyncFileEntry>,
}

/// `GET /v2/episodes/{id}/sync-manifest` — everything the upload loop needs
/// to decide skip/create/update and to verify uploads: per-file sizes + MD5s
/// (computed streaming, off the request thread) plus the capture-activity
/// signals.
pub(super) async fn get_sync_manifest(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let manifest = tokio::task::spawn_blocking(move || {
        let library = &state.config.library_dir;
        let discovered =
            episode_store::EpisodeStore::find_by_library_id(library, &id)?;
        let lock = episode_store::recording_lock(
            library,
            &id,
            discovered
                .as_ref()
                .map(episode_store::EpisodeStore::capture_id),
        );
        let _serialized = lock.lock();
        let store =
            episode_store::EpisodeStore::find_by_library_id(library, &id)?;
        if store.as_ref().map(|s| s.capture_id())
            != discovered.as_ref().map(|s| s.capture_id())
        {
            return Err(ApiError::conflict("Recording changed during sync"));
        }
        build_sync_manifest(&state, id, store.as_ref(), owner.as_deref())
    })
    .await
    .map_err(|e| ApiError::internal(format!("manifest task: {e}")))??;
    Ok(([("cache-control", "private, no-store")], Json(manifest)))
}

pub(super) fn build_sync_manifest(
    state: &AppState,
    id: String,
    store: Option<&episode_store::EpisodeStore>,
    owner: Option<&str>,
) -> Result<SyncManifest, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let (capture_id, subtitles_format, last_take_at_ms, subtitles_path) =
        match &store {
            Some(s) => (
                Some(s.capture_id().to_string()),
                Some(s.subtitles_format().to_string()),
                s.last_take_at_ms()?,
                Some(s.subtitles_path()),
            ),
            None => {
                let path = episode_store::restored_subtitles_path(
                    &state.config.library_dir,
                    &id,
                );
                let format = path.is_file().then(|| "txt".to_string());
                (None, format, None, Some(path))
            }
        };
    let capturing = capture_id
        .as_deref()
        .map(|cid| {
            capture::CaptureManager::global(&state.config.library_dir)
                .is_active(cid)
                || episode_store::store_lock(cid).pending_finishes() != 0
        })
        .unwrap_or(false);

    let restore_revision =
        read_restore_revision(&state.config.library_dir, &id).map_err(|e| {
            ApiError::internal(format!("restore revision: {e}"))
        })?;
    let files = sync_files(state, &id, subtitles_path)
        .map_err(|e| ApiError::internal(format!("manifest hash: {e}")))?;
    use sha2::Digest;
    let sync_version = owner
        .zip(store)
        .filter(|(owner, store)| !capturing && store.may_sync_to(owner))
        .map(|(owner, store)| {
            let snapshot = serde_json::json!([
                owner,
                id,
                store.capture_id(),
                store.sync_revision(),
                restore_revision,
                files
            ]);
            format!("{:x}", sha2::Sha256::digest(snapshot.to_string()))
        });
    let drive_sync_eligible = owner
        .zip(store)
        .is_some_and(|(owner, store)| store.may_sync_to(owner));
    Ok(SyncManifest {
        episode_id: id,
        capture_id,
        drive_sync_eligible,
        sync_version,
        lang: sidecar.lang.clone(),
        title: sidecar.title.clone(),
        capturing,
        last_take_at_ms,
        subtitles_format,
        restore_revision,
        files,
    })
}

fn sync_files(
    state: &AppState,
    id: &str,
    subtitles_path: Option<PathBuf>,
) -> std::io::Result<Vec<SyncFileEntry>> {
    let mut candidates: Vec<(&'static str, PathBuf)> = vec![
        ("audio", state.audio_path(id)),
        ("sidecar", state.sidecar_path(id)),
        ("recap", state.recap_audio_path(id)),
    ];
    if let Some(path) = subtitles_path {
        candidates.push(("subtitles", path));
    }
    let mut files = Vec::new();
    for (kind, path) in candidates {
        match sync_file_checksums(&path) {
            Ok((size, md5, sha256)) => files.push(SyncFileEntry {
                kind,
                size,
                md5,
                sha256,
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(files)
}

fn sync_file_checksums(
    path: &std::path::Path,
) -> std::io::Result<(u64, String, String)> {
    use sha2::Digest;
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut md5 = md5::Md5::new();
    let mut sha256 = sha2::Sha256::new();
    let mut buffer = [0; 32 * 1024];
    let mut size = 0;
    loop {
        let len = file.read(&mut buffer)?;
        if len == 0 {
            break;
        }
        size += len as u64;
        md5.update(&buffer[..len]);
        sha256.update(&buffer[..len]);
    }
    Ok((
        size,
        format!("{:x}", md5.finalize()),
        format!("{:x}", sha256.finalize()),
    ))
}
