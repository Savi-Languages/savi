use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct IngestBody {
    pub(super) episode_id: String,
    subtitle_path: PathBuf,
    pub(super) audio_path: PathBuf,
    pub(super) title: Option<String>,
    pub(super) lang: Option<String>,
}

/// Manual M1 ingest: condense runs off the request thread; sidecar metadata
/// (title/lang) is patched after, since condense doesn't know it.
pub(super) async fn post_ingest(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<IngestBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&body.episode_id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    tokio::task::spawn_blocking(move || {
        let library = &state.config.library_dir;
        with_recording_writer(
            library,
            &body.episode_id,
            owner.as_deref(),
            |_| {
                // The source audio covers the whole subtitle track.
                let output = condense::condense(
                    &body.subtitle_path,
                    &body.audio_path,
                    library,
                    &body.episode_id,
                    None,
                )
                .map_err(|e| ApiError::bad_request(format!("condense: {e}")))?;
                // Patch sidecar metadata (read-modify-write; struct is
                // Deserialize).
                let mut sidecar = state.load_sidecar(&body.episode_id)?;
                if body.title.is_some() {
                    sidecar.title = body.title;
                }
                sidecar.lang =
                    body.lang.or(Some(state.config.default_lang.clone()));
                let pretty =
                    serde_json::to_string_pretty(&sidecar).map_err(|e| {
                        ApiError::internal(format!("sidecar rewrite: {e}"))
                    })?;
                std::fs::write(state.sidecar_path(&body.episode_id), pretty)
                    .map_err(|e| {
                        ApiError::internal(format!("sidecar write: {e}"))
                    })?;

                Ok(Json(serde_json::json!({
                    "audioPath": output.audio_path,
                    "sidecarPath": output.sidecar_path,
                    "totalLines": output.total_lines,
                    "keptDurationMs": output.kept_duration_ms,
                    "sourceDurationMs": output.source_duration_ms,
                })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("ingest task: {e}")))?
}

// ── YouTube ingest ───────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct YoutubeIngestBody {
    /// A YouTube watch/share/shorts URL, or a bare 11-character video id.
    url: String,
    /// Defaults to `yt-<videoId>`.
    pub(super) episode_id: Option<String>,
    /// Caption language to fetch. Defaults to the daemon's `default_lang`.
    pub(super) lang: Option<String>,
    /// Overrides the video's own title in the sidecar.
    pub(super) title: Option<String>,
    /// Accept YouTube ASR when no human captions exist. Off by default —
    /// see `youtube::CaptionTrust`.
    #[serde(default)]
    allow_auto_captions: bool,
}

/// YouTube ingest: fetch timeline-true audio + the real caption track, then
/// condense exactly as the manual path does.
///
/// This is the ingest route that needs no alignment knob. Manual ingest
/// (`POST /v2/ingest`) takes audio the user captured "any old way", which is
/// timeline-suspect by construction; here `yt-dlp` gives us the full audio
/// stream from t=0 against captions timed to the same origin, so subtitle
/// timings drive the condense directly.
pub(super) async fn post_ingest_youtube(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<YoutubeIngestBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let video_id = youtube::extract_video_id(&body.url)?;
    let episode_id = body
        .episode_id
        .unwrap_or_else(|| youtube::default_episode_id(&video_id));
    if !valid_id(&episode_id) {
        return Err(ApiError::bad_request(format!(
            "invalid episode id {episode_id:?}"
        )));
    }
    let lang = normalize_lang(
        body.lang.as_deref().unwrap_or(&state.config.default_lang),
    );

    // Downloads land under a dot-prefixed working dir, which `valid_id`
    // rejects — so a scratch dir can never be mistaken for an episode.
    //
    // The dir is per-REQUEST, not per-video: two concurrent ingests of the same
    // video would otherwise share one scratch dir and delete each other's
    // partial downloads mid-flight.
    let work_dir = state
        .config
        .library_dir
        .join(".youtube")
        .join(format!("{video_id}-{}", uuid::Uuid::new_v4()));
    let library = state.config.library_dir.clone();
    let allow_auto = body.allow_auto_captions;
    let (work, id, want_lang) =
        (work_dir.clone(), episode_id.clone(), lang.clone());

    let fetched = tokio::task::spawn_blocking(move || {
        let fetched = youtube::fetch(&video_id, &want_lang, allow_auto, &work)?;
        // Auto-captions are rolling windows; collapse before condensing or
        // duplicated text inflates every per-lemma exposure count.
        let (subtitles, collapsed_away) = youtube::normalize_subtitles(
            &fetched.subtitle_path,
            fetched.track.trust,
        )?;
        with_recording_writer(&library, &id, owner.as_deref(), |_| {
            let condensed = condense::condense(
                &subtitles,
                &fetched.audio_path,
                &library,
                &id,
                None,
            )
            .map_err(|e| ApiError::bad_request(format!("condense: {e}")))?;
            // Patch what condense couldn't know (it only ever saw two files).
            let mut sidecar = state.load_sidecar(&id)?;
            sidecar.title = body
                .title
                .or(fetched.meta.title.clone())
                .or(Some(id.clone()));
            sidecar.lang = Some(want_lang.clone());
            sidecar.source = Some(youtube::canonical_url(&fetched.meta.id));
            sidecar.caption_trust =
                Some(fetched.track.trust.as_str().to_string());
            let pretty =
                serde_json::to_string_pretty(&sidecar).map_err(|e| {
                    ApiError::internal(format!("sidecar rewrite: {e}"))
                })?;
            std::fs::write(state.sidecar_path(&id), pretty).map_err(|e| {
                ApiError::internal(format!("sidecar write: {e}"))
            })?;

            Ok((fetched, condensed, collapsed_away, sidecar))
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("youtube ingest task: {e}")))?;

    // The raw full-length download is scratch: the condensed .m4a and sidecar
    // are the deliverable, so it never becomes a stored copy of the source.
    // Cleaned on the error path too, hence before `?`.
    //
    // A failure here means source media IS still on disk, which contradicts the
    // promise this route makes — so it gets logged rather than swallowed. It is
    // still not fatal: the deliverable is already written, and failing the
    // request would be a worse answer than a leaked scratch dir.
    if let Err(e) = std::fs::remove_dir_all(&work_dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi youtube: could not remove scratch dir {} — the raw \
                 download is still on \
                 disk: {e}",
                work_dir.display()
            );
        }
    }
    let (fetched, output, collapsed_away, sidecar) = fetched?;

    Ok(Json(serde_json::json!({
        "episodeId": episode_id,
        "videoId": fetched.meta.id,
        "title": sidecar.title,
        "lang": lang,
        "captionTrust": fetched.track.trust.as_str(),
        "captionLangTag": fetched.track.lang_tag,
        "collapsedCues": collapsed_away,
        "audioPath": output.audio_path,
        "sidecarPath": output.sidecar_path,
        "totalLines": output.total_lines,
        "keptDurationMs": output.kept_duration_ms,
        "sourceDurationMs": output.source_duration_ms,
        // yt-dlp's own duration, so a caller can confirm the audio it got
        // matches the video it asked for (a timeline-true sanity check).
        "videoDurationMs": fetched.meta.duration_ms,
    })))
}

// ── Capture sessions (M2: extension → daemon) ───────────────────────────
