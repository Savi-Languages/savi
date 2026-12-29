use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CaptureChunkQuery {
    pub(super) capture_id: String,
    pub(super) segment_id: String,
    #[serde(default)]
    pub(super) media_time_ms: i64,
    #[serde(default = "default_rate")]
    pub(super) rate: f32,
    // The auth middleware consumes ?token=; tolerate it here too.
    #[allow(dead_code)]
    pub(super) token: Option<String>,
}

fn default_rate() -> f32 {
    1.0
}

pub(super) fn capture_writer(
    owner: &EventOwner,
    account: AccountStatus,
) -> capture::CaptureWriter<'_> {
    match (owner.0.as_deref(), account) {
        (Some(owner), _) => capture::CaptureWriter::Verified(owner),
        (_, AccountStatus::Mismatch) => capture::CaptureWriter::Mismatched,
        _ => capture::CaptureWriter::Offline,
    }
}

pub(super) async fn post_capture_chunk(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Query(q): Query<CaptureChunkQuery>,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    run_capture_task(move || {
        let manager =
            capture::CaptureManager::global(&state.config.library_dir);
        let written = manager.append_chunk_from(
            &q.capture_id,
            &q.segment_id,
            q.media_time_ms,
            q.rate,
            &body,
            capture_writer(&owner, account),
        )?;
        Ok(Json(serde_json::json!({ "bytes": written })))
    })
    .await
}

/// `POST /v2/audio/fragment` — bring audio bytes to the current format: a
/// **fragmented** MP4 with an up-front `sidx` index.
///
/// Bytes in, bytes out. Deliberately stateless and episode-agnostic, because
/// the caller is migrating audio that lives in the user's Google Drive and has
/// no local presence at all — and because the daemon must not learn to talk to
/// Drive (it holds no cloud credential and does no outbound I/O). The client
/// downloads, hands the bytes here, and uploads the result back. The
/// credential stays where it belongs and the daemon just runs ffmpeg.
///
/// No re-encode, no quality loss. Input already in the current format
/// (fragmented AND indexed with a `sidx`) is returned untouched, so a re-run
/// costs one structural check. Fragmented input WITHOUT the index — the
/// 0.29.0–0.76.5 format — gets it inserted, bit-preserving (0.76.6); anything
/// else is stream-copy remuxed and then indexed
/// (`condense::fragment_audio_bytes`).
pub(super) async fn post_audio_fragment(
    body: axum::body::Bytes,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;
    if body.is_empty() {
        return Err(ApiError::bad_request("empty body"));
    }
    if condense::is_indexed_fragmented_mp4(&body) {
        return Ok(([(axum::http::header::CONTENT_TYPE, "audio/mp4")], body)
            .into_response());
    }
    let out = tokio::task::spawn_blocking(move || {
        condense::fragment_audio_bytes(&body)
    })
    .await
    .map_err(|e| ApiError::internal(format!("fragment task: {e}")))?
    .map_err(|e| ApiError::internal(format!("fragment: {e}")))?;
    Ok(
        ([(axum::http::header::CONTENT_TYPE, "audio/mp4")], out)
            .into_response(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PlaybackStateBody {
    pub(super) capture_id: String,
    pub(super) playback_generation: Option<String>,
    /// Per-capture strictly-increasing batch counter; stale batches are
    /// dropped whole (HTTP reordering / background retries).
    pub(super) seq: u64,
    pub(super) ops: Vec<capture_audio::WireSegmentOp>,
}

/// SV-18: playback-state ops from the extension (segment-start/segment-end
/// with media time + rate) — the daemon-recording replacement for the webm
/// chunk stream. Registers segments with the `CaptureManager` (manifest) and
/// forwards the cuts to the audio engine, re-arming a watchdog-stopped tap
/// on the way.
pub(super) async fn post_capture_playback_state(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<PlaybackStateBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    run_capture_task(move || {
        let manager =
            capture::CaptureManager::shared(&state.config.library_dir);
        apply_playback_state(
            &state,
            manager,
            body,
            capture_writer(&owner, account),
        )
    })
    .await
}

pub(super) fn apply_playback_state(
    state: &AppState,
    manager: &Arc<capture::CaptureManager>,
    body: PlaybackStateBody,
    writer: capture::CaptureWriter<'_>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let lifecycle = capture::lifecycle_lock(&body.capture_id);
    let _playback = lifecycle.lock().unwrap();
    if !manager.is_active(&body.capture_id) {
        // Not an error: the session was finished behind the extension's back
        // (orphan sweep after a long idle, daemon restart). Saying so lets
        // the extension drop its stale bookkeeping and restart the capture —
        // the new take merges with what was already finished.
        return Ok(Json(
            serde_json::json!({ "ok": false, "sessionGone": true }),
        ));
    }
    if !manager.accepts_playback_generation(
        &body.capture_id,
        body.playback_generation.as_deref(),
    ) {
        return Ok(Json(serde_json::json!({
            "ok": false,
            "staleGeneration": true,
            "staleSeq": false
        })));
    }
    manager.authorize_playback_writer(&body.capture_id, writer)?;
    manager.touch(&body.capture_id);

    // Re-arm whenever the tap SHOULD be live and isn't. Two ways that happens:
    // the inactivity watchdog stopped it during a long pause, or the daemon
    // restarted and the (in-memory) engine lost the session entirely while
    // `reload()` restored it from disk.
    //
    // The second case used to fall through to the "never armed" branch below
    // and report `audio: "off"` for the rest of the session — every later op a
    // silent no-op, the tap never re-armed, while the extension went on showing
    // "recording". Whole stretches of a watched episode reached no take at all.
    // Asking the SESSION (whose audio intent is persisted) instead of the
    // engine is what distinguishes the two.
    //
    // Only when the tap is genuinely IDLE, though. `status(id)` reports "not
    // recording" both when nothing is recording and when a DIFFERENT capture
    // is, so re-arming on it alone meant every still-chattering session tried
    // to seize the tap from whichever one actually had it — each keepalive a
    // fresh attempt, several a minute. Whoever spoke first won, and after a
    // daemon restart that is usually a tab from the last session rather than
    // the episode being watched now. An explicit `capture/start` is the way to
    // take the tap (see `start_taking_over`); a keepalive is not.
    if state.audio_engine.live_capture_id().is_none() {
        if let Some(hint) = manager.audio_hint(&body.capture_id) {
            let source = (state.tap_factory)(hint.as_deref());
            let reporter = segment_close_reporter(
                manager.clone(),
                body.capture_id.clone(),
            );
            if let Err(e) =
                state.audio_engine.start(&body.capture_id, source, reporter)
            {
                eprintln!(
                    "savi: audio re-arm failed for {}: {e}",
                    body.capture_id
                );
            }
        }
    }

    // Audio was never armed for this session (disabled / legacy / tap
    // unavailable): accept the ops as a no-op — no phantom segments in the
    // manifest — so the extension's send loop needs no special-casing.
    //
    // Accepting them is right; doing it SILENTLY was not. For a subtitles-only
    // session this is the intended outcome. For a session that asked to record,
    // it means every segment op for the rest of the episode vanishes here while
    // the extension goes on showing "capturing episode" — a whole watched
    // episode reaching no take at all, with the only trace a working dir that
    // finishes empty. So say which of the two this is: in the response, so the
    // client can act on it, and once through the warning channel, so it reaches
    // stderr and analytics without one dead tap flooding either.
    if !state.audio_engine.status(&body.capture_id).0 {
        return Ok(playback_audio_off(state, manager, &body));
    }

    dispatch_playback(state, manager, &body)
}

fn playback_audio_off(
    state: &AppState,
    manager: &capture::CaptureManager,
    body: &PlaybackStateBody,
) -> Json<serde_json::Value> {
    let requested = manager.audio_hint(&body.capture_id).is_some();
    if requested && state.note_audio_off_once(&body.capture_id) {
        state.report_warning(CaptureWarning {
            code: "audio_requested_but_off".into(),
            message: format!(
                "\"{}\": audio recording was requested but no tap is live \
                 — segment ops are being \
                 discarded and this session will finish with subtitles \
                  only.",
                body.capture_id
            ),
            properties: serde_json::json!({ "captureId": body.capture_id }),
        });
    }
    Json(serde_json::json!({
        "ok": true,
        "staleSeq": false,
        "audio": "off",
        "audioRequested": requested,
    }))
}

pub(super) fn dispatch_playback(
    state: &AppState,
    manager: &capture::CaptureManager,
    body: &PlaybackStateBody,
) -> Result<Json<serde_json::Value>, ApiError> {
    let outcome =
        state
            .audio_engine
            .try_apply_ops(&body.capture_id, body.seq, || {
                manager.prepare_playback(&body.capture_id, &body.ops)
            })?;
    // A takeover or the watchdog may disarm the tap after our status
    // check. No cursor means there was no stale sequence to recover.
    if outcome.last_seq.is_none() {
        return Ok(playback_audio_off(state, manager, body));
    }
    // What is ACTUALLY being recorded, so the client can notice that a segment
    // it believes open was closed underneath it (liveness timeout, refused
    // re-open) and cut a fresh one at the live playhead. Read after applying,
    // but the engine consumes commands on its own thread — so this can still
    // lag by a poll for ops in THIS batch. The client only acts on it for
    // keepalives (a segment it asserted seconds ago), which is never in doubt.
    //
    // Reported in the CLIENT's numbering, not the namespaced key: the client
    // compares this against its own `segmentId`, so answering `g2-s0` to a
    // client that said `s0` would be a permanent mismatch — it would re-anchor,
    // mismatch again, and shred the capture into fragments.
    let open = state
        .audio_engine
        .open_segment(&body.capture_id)
        .map(|key| manager.client_segment_id(&body.capture_id, &key));
    Ok(Json(serde_json::json!({
        "ok": outcome.applied,
        "staleSeq": !outcome.applied,
        "lastSeq": outcome.last_seq,
        "audio": if outcome.recording { "recording" } else { "idle" },
        "openSegment": open,
    })))
}
