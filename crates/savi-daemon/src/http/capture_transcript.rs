use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaptureSubtitlesBody {
    pub(super) capture_id: String,
    pub(super) playback_generation: Option<String>,
    pub(super) content: String,
    pub(super) format: String,
}

pub(super) async fn post_capture_subtitles(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<CaptureSubtitlesBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let format = match body.format.as_str() {
        "srt" | "vtt" => body.format,
        other => {
            return Err(ApiError::bad_request(format!(
                "unsupported format '{other}'"
            )))
        }
    };
    run_capture_task(move || {
        let manager =
            capture::CaptureManager::global(&state.config.library_dir);
        manager.set_subtitles_from(
            &body.capture_id,
            body.playback_generation.as_deref(),
            body.content,
            format,
            capture_writer(&owner, account),
        )?;
        Ok(Json(serde_json::json!({ "ok": true })))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EpisodeTranscriptBody {
    pub(super) episode_id: String,
    pub(super) content: String,
    #[serde(default)]
    pub(super) format: Option<String>,
}

/// Store an episode's FULL subtitle track without a capture/recording session,
/// so the episode-gist (whole-episode context for the scene lens) works even
/// when the user only hover-mines. The extension sends `currentSubtitles()`
/// once per episode; we write it where [`episode_transcript`] reads from
/// (`.episodes/<captureId>/subtitles.<fmt>`). Idempotent: re-sending the same
/// track overwrites with identical bytes (so the gist cache key is unchanged).
/// A captured track may only be replaced by its verified sync owner.
pub(super) async fn post_episode_transcript(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<EpisodeTranscriptBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.episode_id.trim().is_empty() {
        return Err(ApiError::bad_request("episodeId required"));
    }
    if body.content.trim().is_empty() {
        return Err(ApiError::bad_request("content required"));
    }
    // Allowlist the extension (path component) so a hostile `format` can't
    // escape the episode directory.
    let ext = match body.format.as_deref() {
        Some("vtt") => "vtt",
        Some("ass") => "ass",
        _ => "srt",
    };
    let library = state.config.library_dir.clone();
    let capture_id = capture::safe(&body.episode_id);
    tokio::task::spawn_blocking(move || {
        write_capture_transcript(
            &library,
            &capture_id,
            &body.content,
            ext,
            owner.as_deref(),
            None,
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("transcript task: {e}")))??;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub(super) fn write_capture_transcript(
    library: &std::path::Path,
    capture_id: &str,
    content: &str,
    ext: &str,
    owner: Option<&str>,
    finish_generation: Option<u32>,
) -> Result<Option<PathBuf>, ApiError> {
    let lock = episode_store::store_lock(capture_id);
    let _serialized = lock.lock();
    let mut store = episode_store::EpisodeStore::open(library, capture_id)?;
    let dir = library.join(".episodes").join(capture_id);
    let separate = match require_recording_writer(store.as_ref(), owner) {
        Ok(()) => None,
        Err(_) if finish_generation.is_some() => Some(
            library
                .join(".local-transcripts")
                .join(capture_id)
                .join(format!("{}.{ext}", uuid::Uuid::new_v4())),
        ),
        Err(error) => return Err(error),
    };
    if let Some(generation) = finish_generation.filter(|_| separate.is_none()) {
        if lock.newer_capture_subtitle_format(generation).is_some() {
            return Ok(None);
        }
        if let Some(store) = &mut store {
            store.publish_subtitles(content, ext)?;
            lock.note_capture_subtitles(generation, ext);
            return Ok(None);
        }
    }
    let path = separate
        .clone()
        .unwrap_or_else(|| dir.join(format!("subtitles.{ext}")));
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            ApiError::internal(format!("transcript directory: {e}"))
        })?;
    }
    std::fs::write(path, content)
        .map_err(|e| ApiError::internal(format!("write transcript: {e}")))?;
    if let Some(generation) = finish_generation.filter(|_| separate.is_none()) {
        lock.note_capture_subtitles(generation, ext);
    }
    Ok(separate)
}
