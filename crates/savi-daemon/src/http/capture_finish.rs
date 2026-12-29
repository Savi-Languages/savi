use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaptureFinishBody {
    pub(super) capture_id: String,
    pub(super) playback_generation: Option<String>,
}

pub(super) async fn post_capture_finish(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CaptureFinishBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    finish_capture_session(
        &state,
        &body.capture_id,
        capture::FinishRequest::Client(body.playback_generation),
    )
    .await?
    .map(Json)
    .ok_or_else(|| capture::CaptureError::UnknownSession.into())
}

pub(super) async fn run_capture_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|e| ApiError::internal(format!("capture worker: {e}")))?
}

pub(super) fn claim_capture(
    state: &AppState,
    capture_id: &str,
    request: capture::FinishRequest,
) -> Result<
    Option<(capture::CaptureSession, episode_store::PendingFinish)>,
    capture::CaptureError,
> {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    manager.take_for_finish(capture_id, request, || {
        state.audio_engine.stop(capture_id)
    })
}

/// Finish one capture session — the shared body of `POST /v2/capture/finish`
/// and the orphan sweeper.
async fn finish_capture_session(
    state: &Arc<AppState>,
    capture_id: &str,
    request: capture::FinishRequest,
) -> Result<Option<serde_json::Value>, ApiError> {
    // Detach before claiming. A disconnected client must not strand a
    // capture between the blocking claim and the finish bookkeeping.
    let state = state.clone();
    let owned_id = capture_id.to_owned();
    tokio::spawn(async move {
        let claim_state = state.clone();
        let claim_id = owned_id.clone();
        let Some((session, finish_permit)) = run_capture_task(move || {
            claim_capture(&claim_state, &claim_id, request)
                .map_err(ApiError::from)
        })
        .await?
        else {
            return Ok(None);
        };
        let generation = session.segment_generation;
        let manager =
            capture::CaptureManager::global(&state.config.library_dir);
        let result = finish_claimed_capture(&state, manager, session).await;
        let success = result.is_ok().then_some(generation);
        let _ = tokio::task::spawn_blocking(move || {
            capture::complete_finish(
                manager,
                &owned_id,
                finish_permit,
                success,
            );
        })
        .await;
        result.map(Some)
    })
    .await
    .map_err(|e| ApiError::internal(format!("capture task: {e}")))?
}

pub(super) async fn finish_claimed_capture(
    state: &AppState,
    manager: &'static capture::CaptureManager,
    session: capture::CaptureSession,
) -> Result<serde_json::Value, ApiError> {
    // Capture the transcript before stitching consumes the session so a
    // capture with no usable audio can still save its subtitles.
    let transcript_owner = session.sync_owner.clone();
    let transcript = session.subtitles.clone();
    let audio_requested = session.audio == Some(true);
    let episode_id = session.episode_id.clone();
    let generation = session.segment_generation;
    let display_name =
        session.title.clone().unwrap_or_else(|| episode_id.clone());

    let owned_id = session.capture_id.clone();
    let capture_id: &str = &owned_id;
    let library = state.config.library_dir.clone();
    let result = tokio::task::spawn_blocking(move || {
        capture::finish_session_serialized(session, &library)
    })
    .await
    .map_err(|e| ApiError::internal(format!("capture task: {e}")))?;
    match result {
        Ok(output) => {
            // The outcome, on the one path that had nothing to say about
            // itself. Arming the tap and opening each segment are logged; a
            // finish printed only when it FAILED, so "did the episode
            // actually land in the library?" could be answered only by
            // listing `.episodes` or re-reading the response the client
            // already threw away. It is the last question a capture raises
            // and was the only one with no answer in the log.
            eprintln!(
                "savi: capture {capture_id} stored as \"{}\" — {} \
                 segment(s), {} line(s), {:.1} min kept of {:.1} min \
                 covered",
                output.library_id,
                output.segments_stitched,
                output.condense.total_lines,
                output.condense.kept_duration_ms as f64 / 60_000.0,
                output.covered_ms as f64 / 60_000.0,
            );
            // The same moment, counted. Note what is NOT here:
            // `library_id`, which the line above prints and which is an
            // episode title.
            state.report_event(CaptureEvent {
                code: "capture_stored".into(),
                properties: serde_json::json!({
                    "segments": output.segments_stitched,
                    "lines": output.condense.total_lines,
                    "keptMs": output.condense.kept_duration_ms,
                    "coveredMs": output.covered_ms,
                }),
            });
            // The 42 KB-stub check: a finish whose kept audio is absurd for
            // what was watched succeeded MECHANICALLY while failing the
            // user. Say so everywhere the numbers travel — stderr, the
            // analytics relay, and the finish response (so the extension's
            // console names it in the browser where the user actually is).
            let suspicious = capture::suspicious_condense(
                output.covered_ms,
                output.condense.kept_duration_ms,
                output.condense.total_lines,
            );
            if let Some(why) = &suspicious {
                state.report_warning(CaptureWarning {
                    code: "condense_suspicious".into(),
                    message: format!("\"{display_name}\": {why}"),
                    properties: serde_json::json!({
                        "coveredMs": output.covered_ms,
                        "keptMs": output.condense.kept_duration_ms,
                        "totalLines": output.condense.total_lines,
                    }),
                });
            }
            Ok(serde_json::json!({
                // Relative library id `<show>/<episode>` — what the library
                // API now addresses this episode by (not the flat file
                // stem).
                "episodeId": output.library_id,
                "segmentsStitched": output.segments_stitched,
                "totalLines": output.condense.total_lines,
                "keptDurationMs": output.condense.kept_duration_ms,
                "coveredMs": output.covered_ms,
                "condenseWarning": suspicious,
            }))
        }
        Err(
            no_audio @ (capture::CaptureError::NoSegments
            | capture::CaptureError::AllSegmentsLost { .. }),
        ) => {
            // Two very different reasons to have no audio to stitch, one
            // outcome: keep the transcript. `NoSegments` is the expected
            // quiet case (recording off / tap unavailable).
            // `AllSegmentsLost` is the user having recorded with audio ON
            // and every segment being gone — the end of a watch session is
            // the worst place to say nothing, so it goes through the
            // warning channel (stderr + analytics + the finish response the
            // extension console prints) before we fall back. Before this,
            // both landed here identically, and several dogfood captures
            // lost all their audio to a mid-capture daemon restart with the
            // only trace being ffmpeg lines in a log.
            let audio_lost = match &no_audio {
                capture::CaptureError::AllSegmentsLost {
                    announced,
                    missing,
                    unreadable,
                    silent,
                } => {
                    // `silent` gets its own sentence rather than a count in
                    // a list, because it points somewhere else entirely:
                    // the files were fine and empty, so the thing that
                    // failed is the tap, and "unreadable" sent at least one
                    // reader off to audit the wav writer instead.
                    let why =
                        if *silent > 0 && *missing == 0 && *unreadable == 0 {
                            format!(
                                "recorded {announced} audio segment(s) and \
                         kept none — every one was EMPTY, \
                         meaning the tap captured no audio at all for \
                          this session (not a damaged file). \
                         Check which source app the tap matched; the \
                          capture start line names it. \
                         The transcript was kept."
                            )
                        } else {
                            format!(
                                "recorded {announced} audio segment(s) and \
                         kept none — {silent} empty (the tap \
                         captured nothing), {missing} missing on disk, \
                          {unreadable} unreadable. \
                         Audio for this session is lost; the \
                          transcript was kept."
                            )
                        };
                    state.report_warning(CaptureWarning {
                        code: "all_segments_lost".into(),
                        message: format!("\"{display_name}\": {why}"),
                        properties: serde_json::json!({
                            "announced": announced,
                            "missing": missing,
                            "unreadable": unreadable,
                            "silent": silent,
                        }),
                    });
                    Some(why)
                }
                _ => None,
            };
            let (content, format) = transcript.ok_or_else(|| {
                ApiError::bad_request(
                    "capture has no subtitles and no \
                 audio segments",
                )
            })?;
            let ext = match format.as_str() {
                "vtt" => "vtt",
                _ => "srt",
            };
            let total_lines = crate::condense::parse_subtitles(&content)
                .map(|l| l.len())
                .unwrap_or(0);
            let library = state.config.library_dir.clone();
            let finish_id = owned_id.clone();
            let local_transcript = run_capture_task(move || {
                write_capture_transcript(
                    &library,
                    &finish_id,
                    &content,
                    ext,
                    transcript_owner.as_deref(),
                    Some(generation),
                )
            })
            .await?;
            eprintln!(
                "savi: capture {capture_id} stored SUBTITLES ONLY — \
                 {total_lines} line(s), no audio episode{}",
                if audio_requested {
                    " (audio was requested and none was \
                 recorded)"
                } else {
                    ""
                }
            );
            // `audioRequested` is the whole point: false is a mode, true is
            // a watched episode that produced no take. Without this the two
            // are one number and the failure is uncountable.
            state.report_event(CaptureEvent {
                code: "capture_stored_subtitles_only".into(),
                properties: serde_json::json!({
                    "lines": total_lines,
                    "audioRequested": audio_requested,
                    "audioLost": audio_lost.is_some(),
                }),
            });
            let mut result = serde_json::json!({
                "transcriptOnly": true,
                "totalLines": total_lines,
                // Present only when audio was recorded and lost — the
                // extension console names it where the user actually is.
                "audioLost": audio_lost,
                // Whether audio was asked for at all. `true` here means the
                // session recorded nothing it was told to record: not a
                // save.
                "audioRequested": audio_requested,
            });
            if let Some(path) = local_transcript {
                result["localTranscriptPath"] = serde_json::json!(path);
            }
            Ok(result)
        }
        Err(e) => {
            // The end of a watch session is the worst place to fail
            // quietly: the recording is over, the episode is not in the
            // library, and the only signal is a toast in a browser tab the
            // user has probably already closed. Stitching writes the take
            // and the deliverable, so a full disk lands here as readily as
            // it does mid-capture.
            //
            // The marker keeps this failure from RECURRING: without it,
            // reload resurrects the session on every daemon start and the
            // orphan sweeper re-runs this same finish — same failure, same
            // dialog — 90 idle minutes later, indefinitely.
            let failure = e.to_string();
            let failed_id = owned_id.clone();
            let _ = tokio::task::spawn_blocking(move || {
                capture::record_finish_failure(
                    manager, &failed_id, generation, &failure,
                );
            })
            .await;
            eprintln!("savi: capture {capture_id} finish failed: {e}");
            let detail = capture::finish_failure_message(&e);
            state.report_fault(CaptureFault {
                code: "finish_failed".into(),
                title: format!("Savi couldn't save \"{display_name}\""),
                detail: detail.clone(),
            });
            let mut error = ApiError::from(e);
            error.message = detail;
            Err(error)
        }
    }
}

/// How long a capture session may sit with no activity (no ops, chunks,
/// subtitles, or watched lines) before the sweeper finishes it. Real watching
/// produces a heartbeat every few seconds; this only ever fires when the
/// browser went away without finishing (quit/crash/sleep). Generous, so a
/// long dinner-break pause never trips it — and even if it did, the
/// extension's sessionGone handling restarts the capture and the takes merge.
pub(super) const ORPHAN_IDLE: std::time::Duration =
    std::time::Duration::from_secs(90 * 60);

pub(super) const ORPHAN_SWEEP_EVERY: std::time::Duration =
    std::time::Duration::from_secs(5 * 60);

/// Finish every capture session idle for at least `idle_for`. Best-effort:
/// a session that can't finish (e.g. empty — no subtitles, no segments) is
/// still removed from the registry, so a dead session can never block audio
/// sync forever; its working dir stays on disk for a future resume.
pub(super) async fn sweep_orphan_captures(
    state: &Arc<AppState>,
    idle_for: std::time::Duration,
) {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    for capture_id in manager.idle_ids(idle_for) {
        match finish_capture_session(
            state,
            &capture_id,
            capture::FinishRequest::Idle(idle_for),
        )
        .await
        {
            Ok(None) => {}
            Ok(Some(result)) => {
                eprintln!(
                    "savi: auto-finished idle capture '{capture_id}': {result}"
                );
            }
            Err(e) => {
                eprintln!(
                    "savi: idle capture '{capture_id}' could not finish \
                     ({e:?}) — session released"
                );
            }
        }
    }
}

// ── Takes (multi-capture accumulator dashboard) ──────────────────────────
