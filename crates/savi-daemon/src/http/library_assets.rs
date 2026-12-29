use super::*;

pub(super) async fn get_episode(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Sidecar>, ApiError> {
    Ok(Json(state.load_sidecar(&id)?))
}

#[derive(serde::Deserialize)]
pub(super) struct EpisodeLangBody {
    pub(super) lang: String,
}

/// `POST /v2/episodes/{id}/lang` — set an episode's language, durably.
///
/// Captures whose subtitle language is unknown (sideloaded subs) store
/// `lang: null`; the client tags those with the app's current language mode.
/// Written to BOTH the sidecar (what list/report reads) and the capture's
/// `.episodes/<captureId>/episode.json` (what a take-rebuild regenerates the
/// sidecar from) — a sidecar-only edit is silently undone by the next rebuild.
pub(super) async fn post_episode_lang(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<EpisodeLangBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let lang = body.lang.trim().to_lowercase();
    if lang.is_empty()
        || lang.len() > 8
        || !lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(ApiError::bad_request("invalid lang"));
    }

    tokio::task::spawn_blocking(move || {
        with_recording_writer(
            &state.config.library_dir,
            &id,
            owner.as_deref(),
            |_| {
                // Sidecar — via serde_json::Value to preserve fields this build
                // ignores.
                let sidecar_path = state.sidecar_path(&id);
                let raw =
                    std::fs::read_to_string(&sidecar_path).map_err(|_| {
                        ApiError::not_found(format!("episode '{id}' not found"))
                    })?;
                let mut sidecar: serde_json::Value = serde_json::from_str(&raw)
                    .map_err(|e| {
                        ApiError::internal(format!("sidecar parse: {e}"))
                    })?;
                sidecar["lang"] = serde_json::Value::String(lang.clone());
                std::fs::write(
                    &sidecar_path,
                    serde_json::to_string_pretty(&sidecar).unwrap(),
                )
                .map_err(|e| {
                    ApiError::internal(format!("sidecar write: {e}"))
                })?;

                // The capture metadata (if this episode came from a capture):
                // match on libraryId so future take-rebuilds regenerate the
                // sidecar WITH the lang.
                let captures_dir = state.config.library_dir.join(".episodes");
                if let Ok(entries) = std::fs::read_dir(&captures_dir) {
                    for entry in entries.flatten() {
                        let meta_path = entry.path().join("episode.json");
                        let Ok(meta_raw) = std::fs::read_to_string(&meta_path)
                        else {
                            continue;
                        };
                        let Ok(mut meta) = serde_json::from_str::<
                            serde_json::Value,
                        >(&meta_raw) else {
                            continue;
                        };
                        if meta["libraryId"].as_str() == Some(id.as_str()) {
                            meta["lang"] =
                                serde_json::Value::String(lang.clone());
                            let _ = std::fs::write(
                                &meta_path,
                                serde_json::to_string_pretty(&meta).unwrap(),
                            );
                        }
                    }
                }

                Ok(Json(serde_json::json!({ "ok": true, "lang": lang })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("episode language task: {e}")))?
}

/// Serve `.m4a` audio as **`audio/mp4`** — the registered MIME type for AAC in
/// an MP4 container. ServeFile's extension-based guess yields the nonstandard
/// `audio/m4a`, which WebKit/AVFoundation rejects outright: the desktop
/// webview's `<audio>` failed with NotSupportedError, because the audio URLs
/// carry no file extension (`/v2/episodes/{id}/audio?token=…`), so the
/// Content-Type is all AVFoundation has to go on. Chrome sniffs and forgives;
/// Safari/WKWebView does not.
pub(super) fn m4a_mime() -> mime::Mime {
    "audio/mp4".parse().expect("static mime string")
}

pub(super) async fn get_audio(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let path = state.read_audio_path(&id);
    if !path.exists() {
        return Err(ApiError::not_found(format!("audio for '{id}' not found")));
    }
    // ServeFile handles Range requests (scrubbing on iOS Safari needs 206s).
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve audio: {e}")))?;
    Ok(res.into_response())
}

// ── Audio sync surface ─────────────────────────────────────────────────────
//
// Three routes the (credentialed) client's Drive-upload loop drives. The
// daemon stays deliberately Drive-unaware: it serves bytes + checksums and
// deletes on command; all cloud I/O happens in the client under the user's
// token (CLAUDE.md: the daemon holds no cloud credential).

/// `GET /v2/episodes/{id}/subtitles` — the raw subtitle track exactly as
/// captured, including a full track restored from Drive.
pub(super) async fn get_subtitles(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let root = library_sources::root_for(&state.config.library_dir, &id);
    let store = episode_store::EpisodeStore::find_by_library_id(&root, &id)
        .map_err(|_| {
            ApiError::not_found(
                "Full subtitles are unavailable for this recording",
            )
        })?;
    let path = store
        .map(|store| store.subtitles_path())
        .unwrap_or_else(|| episode_store::restored_subtitles_path(&root, &id));
    let bytes = std::fs::read(path).map_err(|_| {
        ApiError::not_found(format!("subtitles for '{id}' not found"))
    })?;
    Ok((
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; charset=utf-8",
        )],
        bytes,
    )
        .into_response())
}

/// `GET /v2/episodes/{id}/sidecar` — the sidecar file's raw bytes, byte-exact
/// so its MD5 matches the sync-manifest (the parsed `/v2/episodes/{id}`
/// re-serializes and would not). Used by the upload loop.
pub(super) async fn get_sidecar_raw(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let bytes = std::fs::read(state.read_sidecar_path(&id)).map_err(|_| {
        ApiError::not_found(format!("episode '{id}' not found"))
    })?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        bytes,
    )
        .into_response())
}
