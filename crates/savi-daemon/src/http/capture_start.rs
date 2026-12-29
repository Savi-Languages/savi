use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaptureStartBody {
    pub(super) episode_id: String,
    pub(super) show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013") when the site has
    /// one. Display names are localized and drift with the profile language;
    /// the library groups by this, name-falling-back where absent.
    pub(super) show_id: Option<String>,
    pub(super) title: Option<String>,
    pub(super) lang: Option<String>,
    /// SV-18: whether the daemon should record audio for this session via its
    /// own browser tap. `None` = a pre-SV-18 extension that records tab audio
    /// itself and POSTs chunks — the tap must NOT also start (double audio).
    pub(super) audio: Option<bool>,
    /// Browser family hint (`chrome`, `firefox`, …) narrowing the tap's
    /// process match; unknown/absent taps every known browser.
    browser: Option<String>,
    #[serde(default)]
    require_playback_generation: bool,
}

/// The `audio` object in capture-start (and `audio` string in playback-state)
/// responses, so the extension can surface "recording (no audio)" states.
fn audio_status_json(
    state: &str,
    reason: Option<String>,
    source_app: Option<String>,
) -> serde_json::Value {
    serde_json::json!({ "state": state,
         "reason": reason,
         "sourceApp": source_app })
}

/// The engine's close callback: record final wav sizes into the session
/// manifest. Best-effort — the session may already have finished.
pub(super) fn segment_close_reporter(
    manager: Arc<capture::CaptureManager>,
    capture_id: String,
) -> capture_audio::SegmentClosed {
    Arc::new(move |segment_id: &str, bytes: u64| {
        if let Err(e) =
            manager.finish_local_segment(&capture_id, segment_id, bytes)
        {
            eprintln!(
                "savi: segment size record failed for \
                 {capture_id}/{segment_id}: {e}"
            );
        }
    })
}

/// Start (or resume) a capture. The `episodeId` is the platform-stable id the
/// extension derives (e.g. `netflix:<videoId>`); `show`/`title` are scraped
/// page metadata. The returned `captureId` is deterministic
/// (`safe(episodeId)`), so re-starting the same episode resumes it.
///
/// Note: `episodeId` here is NOT a library id — it can contain `:` and other
/// characters `valid_id` rejects. We only reject the trivially empty case;
/// `safe()` makes it filesystem-safe for the working dir, and the final
/// library id is derived from the sanitized show/title at finish.
/// The captures the daemon currently has open.
///
/// The daemon is the only authority on this and, until now, the only one that
/// could not be asked. It ends captures unilaterally — the orphan sweeper reaps
/// any session nobody is feeding — so a client's own bookkeeping is a guess
/// that silently rots. The extension's guess rotting is what produced "a savi
/// capture is already running" for a capture that had been finished hours
/// earlier, unrecoverable without closing the tab.
///
/// Read-only, cheap (a lock and a clone), and safe to poll.
pub(super) async fn get_capture_state(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    let active: Vec<serde_json::Value> = manager
        .active_sessions()
        .into_iter()
        .map(|(capture_id, episode_id)| {
            serde_json::json!({ "captureId": capture_id,
             "episodeId": episode_id })
        })
        .collect();
    Json(serde_json::json!({ "active": active }))
}

pub(super) async fn post_capture_start(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<CaptureStartBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.episode_id.trim().is_empty() {
        return Err(ApiError::bad_request("episodeId is required"));
    }
    run_capture_task(move || {
        let manager =
            capture::CaptureManager::shared(&state.config.library_dir);
        start_capture(&state, manager, body, owner)
    })
    .await
}

pub(super) fn start_capture(
    state: &AppState,
    manager: &Arc<capture::CaptureManager>,
    body: CaptureStartBody,
    owner: Option<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let capture_id = capture::safe(&body.episode_id);
    let lifecycle = capture::lifecycle_lock(&capture_id);
    let _starting = lifecycle.lock().unwrap();
    let playback_generation = body
        .require_playback_generation
        .then(|| uuid::Uuid::new_v4().simple().to_string());
    let capture_id = {
        let lock = episode_store::store_lock(&capture_id);
        let _serialized = lock.lock();
        manager.start_scoped(
            body.episode_id,
            body.show,
            body.show_id,
            body.title,
            body.lang,
            body.audio,
            body.browser.clone(),
            owner,
            playback_generation.clone(),
        )?
    };

    // SV-18: arm the daemon's own audio recording when the extension asked
    // for it. The TCC system-audio prompt fires here, at session start.
    // A fresh start is a fresh chance to be heard: whatever we already said
    // about this id recording nothing no longer describes this session.
    state.clear_audio_off_warning(&capture_id);
    let audio = match body.audio {
        None => audio_status_json("legacy", None, None),
        Some(false) => audio_status_json("disabled", None, None),
        Some(true) => {
            let source = (state.tap_factory)(body.browser.as_deref());
            let reporter =
                segment_close_reporter(manager.clone(), capture_id.clone());
            // Takes the tap from whatever held it: this call is a person
            // opening something to watch, and it must outrank a keepalive from
            // a tab they have forgotten about. Without that, a stale session —
            // typically one restored from disk after a daemon restart, whose
            // extension is still sending ops — holds the tap and the episode
            // actually being watched is refused outright.
            match state.audio_engine.start_taking_over(
                &capture_id,
                source,
                reporter,
            ) {
                Ok(()) => {
                    let (_, source_app) =
                        state.audio_engine.status(&capture_id);
                    // The happy path printed NOTHING, so "is it recording, and
                    // off what?" could only be answered by watching wav files
                    // appear in the working dir. `sourceApp` was already in the
                    // response and surfaced nowhere.
                    eprintln!(
                        "savi: capture {capture_id} recording audio from {}",
                        source_app
                            .as_deref()
                            .unwrap_or("(source not yet known)")
                    );
                    // The head of the funnel. `sourceApp` is a process/bundle
                    // id — WHICH app is being tapped, not WHAT is playing in
                    // it — so it stays on the codes-and-numbers side of the
                    // line while answering the first question every silent
                    // capture raises.
                    state.report_event(CaptureEvent {
                        code: "capture_armed".into(),
                        properties: serde_json::json!({
                            "sourceApp": source_app
                        }),
                    });
                    audio_status_json("recording", None, source_app)
                }
                Err(e) => {
                    eprintln!("savi: capture {capture_id} has NO audio — {e}");
                    // A CODE, not `e`: the reason text carries paths and
                    // device names.
                    state.report_event(CaptureEvent {
                        code: "capture_audio_unavailable".into(),
                        properties: serde_json::json!({
                            "reason": capture_error_code(&e.to_string())
                        }),
                    });
                    audio_status_json("unavailable", Some(e.to_string()), None)
                }
            }
        }
    };
    let mut reply =
        serde_json::json!({ "captureId": capture_id, "audio": audio });
    if let Some(generation) = playback_generation {
        reply["playbackGeneration"] = serde_json::Value::String(generation);
    }
    Ok(Json(reply))
}
