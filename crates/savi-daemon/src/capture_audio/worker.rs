use super::*;

/// One open segment: the writer is created lazily on the first chunk (the
/// wav header needs the tap's sample rate, which only chunks carry).
struct OpenSegment {
    segment_id: String,
    path: PathBuf,
    writer: Option<WavWriter>,
}

/// Close the open segment (if any), report its final size, RETIRE its id so a
/// later `Begin` can never re-open — and truncate — it, and clear the published
/// open-segment so the client can see it is no longer being recorded.
fn close_segment(
    open: &mut Option<OpenSegment>,
    retired: &Retired,
    shared: &Shared,
    on_closed: &SegmentClosed,
) {
    if let Some(seg) = open.take() {
        retired.lock().unwrap().insert(seg.segment_id.clone());
        *shared.open_segment.lock().unwrap() = None;
        let bytes = match seg.writer {
            Some(writer) => match writer.finalize() {
                Ok(bytes) => bytes,
                Err(e) => {
                    eprintln!(
                        "savi: wav finalize failed for {}: {e}",
                        seg.segment_id
                    );
                    0
                }
            },
            None => 0, // no audio ever arrived — no file was created
        };
        on_closed(&seg.segment_id, bytes);
    }
}

/// What the user can actually do about this error.
///
/// `ErrorKind::StorageFull` is still unstable, so the disk-full case is matched
/// on the raw errno (ENOSPC = 28 on unix, ERROR_DISK_FULL = 112 on Windows).
/// Worth the awkwardness: "no space left on device" buried in a Rust io::Error
/// is not what a user reads, and a full disk is the one cause here they can fix
/// themselves — it is what cost the founder an episode.
pub fn remedy_for(e: &std::io::Error) -> &'static str {
    let full = matches!(e.raw_os_error(), Some(28)) && cfg!(unix)
        || matches!(e.raw_os_error(), Some(112)) && cfg!(windows);
    if full {
        "Your disk is full. Free some space, then start the recording again."
    } else {
        "Check that Savi's library folder still exists and is writable, then \
         start the \
         recording again."
    }
}

pub(super) fn run_loop(
    mut source: Box<dyn CaptureSource>,
    cmd_rx: Receiver<Cmd>,
    shared: Arc<Shared>,
    // Segments that have already been closed. A `Begin` naming one of these is
    // REFUSED rather than honoured, because honouring it means
    // `WavWriter::create` truncating a file that already holds audio — see the
    // Begin arm below. Owned by `Active` so it outlives this thread.
    retired: Retired,
    fault: Option<crate::FaultSink>,
    on_closed: SegmentClosed,
    watchdog: Duration,
    liveness: Duration,
) {
    // A write that fails is not a hiccup to log and carry on from: the disk is
    // full, or the library went away. Every later sample fails identically, so
    // the segment is ABANDONED (rather than retried per chunk) and the user is
    // told once. Before this, a full disk printed one line per audio chunk
    // while the extension went on showing "recording" — an episode was lost
    // that way, and nothing in the app ever said so.
    let announce = |code: &str, title: &str, detail: String| {
        let f = crate::CaptureFault {
            code: code.to_string(),
            title: title.to_string(),
            detail,
        };
        eprintln!("savi: CAPTURE FAULT — {}: {}", f.title, f.detail);
        if let Some(sink) = &fault {
            sink(f);
        }
    };
    let mut open: Option<OpenSegment> = None;
    // Per-recorder, so it spans every segment of one capture: the silence that
    // matters is "this session has never recorded anything", not "this segment
    // opened during a quiet moment".
    let mut silence_watch = crate::silence_watch::SilenceWatch::new();
    let mut last_activity = Instant::now();
    // When the CLIENT last said anything about segments lives on `shared`, not
    // here: `start_with_timeouts` needs it too, to tell a live recording from
    // an abandoned one. It is deliberately distinct from `last_activity`, which
    // audio chunks also refresh — the tap keeps delivering samples long after
    // the client has gone, so it cannot answer "is anyone still driving this?".
    shared.touch_client();
    // Set once a client repeats its open segment, proving it speaks the
    // keepalive protocol. Only then can silence be read as absence.
    let mut keepalive_protocol = false;
    let mut pending = None;

    loop {
        loop {
            match pending.take().map_or_else(|| cmd_rx.try_recv(), Ok) {
                Ok(Cmd::Begin { segment_id, path }) => {
                    // Re-asserting the segment already open is a NO-OP.
                    //
                    // The client repeats the current segment periodically so a
                    // dropped op cannot strand the recording (see the keepalive
                    // in the extension's capture controller). Treating that as
                    // a fresh start would close and truncate the wav every few
                    // seconds — turning a safety net into shredded audio.
                    if open.as_ref().is_some_and(|s| s.segment_id == segment_id)
                    {
                        last_activity = Instant::now();
                        shared.touch_client();
                        keepalive_protocol = true;
                        continue;
                    }
                    // The retired set belongs to one engine. The file also
                    // protects audio recovered after restart or tap takeover.
                    if retired.lock().unwrap().contains(&segment_id)
                        || path.metadata().is_ok_and(|meta| meta.len() != 0)
                    {
                        eprintln!(
                            "savi: ignoring re-open of closed segment \
                                 {segment_id} (its audio is already banked)"
                        );
                        last_activity = Instant::now();
                        shared.touch_client();
                        keepalive_protocol = true;
                        continue;
                    }
                    // A genuinely new start implicitly closes the previous
                    // segment, so a lost segment-end self-heals.
                    close_segment(&mut open, &retired, &shared, &on_closed);
                    *shared.open_segment.lock().unwrap() =
                        Some(segment_id.clone());
                    open = Some(OpenSegment {
                        segment_id,
                        path,
                        writer: None,
                    });
                    last_activity = Instant::now();
                    shared.touch_client();
                }
                Ok(Cmd::End) => {
                    close_segment(&mut open, &retired, &shared, &on_closed);
                    last_activity = Instant::now();
                    shared.touch_client();
                }
                #[cfg(test)]
                Ok(Cmd::Barrier(ready)) => {
                    let _ = ready.send(());
                }
                Ok(Cmd::Stop) | Err(TryRecvError::Disconnected) => {
                    close_segment(&mut open, &retired, &shared, &on_closed);
                    shared.alive.store(false, Ordering::Relaxed);
                    source.stop();
                    return;
                }
                Err(TryRecvError::Empty) => break,
            }
        }

        // Bounded drain: a source with a deep backlog (or a test source that
        // is always ready) must not starve the command loop above.
        let mut got_audio = false;
        // Set when the segment's file could not be created at all (the working
        // dir went away, the disk is full). There is nothing to retry — every
        // later chunk fails identically — so the segment is abandoned rather
        // than re-attempted per chunk.
        let mut vanished = false;
        // Set when audio was written and then a write failed part-way: unlike
        // `vanished` there IS a file worth keeping, so the segment is closed
        // normally rather than dropped.
        let mut write_failed = false;
        for _ in 0..64 {
            let Some(chunk) = source.poll_chunk() else {
                break;
            };
            got_audio = true;
            if let Some(app) = chunk.source_app {
                *shared.source_app.lock().unwrap() = Some(app);
            }
            let Some(seg) = open.as_mut() else {
                continue; // no open segment — drop samples immediately
            };
            let writer = match &mut seg.writer {
                Some(writer) => writer,
                None => {
                    match WavWriter::create(&seg.path, chunk.sample_rate_hz) {
                        Ok(writer) => seg.writer.insert(writer),
                        Err(e)
                            if e.kind()
                                == std::io::ErrorKind::AlreadyExists =>
                        {
                            retired
                                .lock()
                                .unwrap()
                                .insert(seg.segment_id.clone());
                            vanished = true;
                            break;
                        }
                        Err(e) => {
                            announce(
                                "segment_create_failed",
                                "Savi can't record this episode",
                                format!(
                                    "Couldn't create the audio file ({e}). \
                                 Recording has stopped for \
                                 this episode — anything you watch now is not \
                                  being saved. \
                                 {}",
                                    remedy_for(&e)
                                ),
                            );
                            vanished = true;
                            // Abandon the whole drain, not just this chunk:
                            // every remaining one fails identically, and
                            // retrying 64 times per loop is 64 log lines saying
                            // one thing.
                            break;
                        }
                    }
                }
            };
            if let Err(e) = writer.append(&chunk.samples) {
                announce(
                    "segment_write_failed",
                    "Savi stopped recording this episode",
                    format!(
                        "Couldn't write audio ({e}). What was captured up to \
                         this point is kept; \
                         everything after it is not. {}",
                        remedy_for(&e)
                    ),
                );
                write_failed = true;
                break; // as above — the rest of this drain fails the same way
            }
            // A write that SUCCEEDS can still be recording nothing. A tap
            // without the system-audio permission delivers perfectly-formed
            // chunks of zeros, so this is the only place the difference is
            // visible while the episode can still be saved. Which fault
            // depends on history: never-audible is the permission story;
            // audible-then-dead is a tap that died mid-episode (the S01E09
            // 42 KB stub), where permission advice would be wrong.
            let warn =
                silence_watch.observe(&chunk.samples, chunk.sample_rate_hz);
            if silence_watch.take_recovery_request() {
                match source.recover() {
                    Ok(false) => {} // adapter has no reconnect support
                    result => {
                        // Rebuilding drops queued samples and may change the
                        // clock. Bank the old WAV; the existing keepalive
                        // response asks the extension for a fresh id at the
                        // current playhead.
                        close_segment(&mut open, &retired, &shared, &on_closed);
                        eprintln!(
                            "savi: reconnecting silent capture; waiting \
                             for a fresh segment"
                        );
                        if let Err(error) = result {
                            announce(
                                "capture_reconnect_failed",
                                "Savi could not reconnect the recording audio",
                                format!(
                                    "Your earlier audio is saved. Pause \
                                     playback and restart recording. {error}"
                                ),
                            );
                        }
                        break;
                    }
                }
            }
            if warn {
                let f = if silence_watch.heard_audio() {
                    crate::silence_watch::went_silent_fault()
                } else {
                    crate::silence_watch::silent_capture_fault()
                };
                announce(&f.code.clone(), &f.title.clone(), f.detail);
            }
        }
        // A failed write ends the segment. Retrying per chunk cannot help — the
        // condition is the disk, not the write — and continuing to hold it open
        // would let `media_start + audio_ms * rate` claim coverage for audio
        // that was never written.
        if write_failed {
            close_segment(&mut open, &retired, &shared, &on_closed);
            last_activity = Instant::now();
        }
        // Drop the segment without invoking the close callback: there is no
        // file, so there is no size to record and the manifest must not learn
        // about a segment that never existed. Not retired either — nothing was
        // banked, so a later re-open would destroy nothing. The published state
        // still has to say it is gone, or the client keeps believing this
        // segment is being recorded when the directory beneath it vanished.
        if vanished {
            open = None;
            *shared.open_segment.lock().unwrap() = None;
        }
        if open.is_some() && got_audio {
            last_activity = Instant::now();
        }

        // LIVENESS: an open segment whose client has stopped talking is
        // abandoned. Close it rather than recording into it until the session
        // finishes — that audio is silence (the tab is gone) and would be
        // claimed as covered, which is how one episode ended up 48% silent.
        //
        // A client that has proven it sends keepalives is held to `liveness`.
        // One that never has gets a much longer grace — but IS still subject to
        // it. Exempting it entirely made the segment un-closeable, and since
        // the watchdog below only fires while `open.is_none()`, un-closeable
        // meant the whole capture never died and the tap was never given up.
        let grace = if keepalive_protocol {
            liveness
        } else {
            liveness * UNPROVEN_LIVENESS_FACTOR
        };
        if open.is_some() && shared.client_silent_for() >= grace {
            eprintln!(
                "savi: no segment ops for {}s — closing the abandoned segment",
                grace.as_secs()
            );
            close_segment(&mut open, &retired, &shared, &on_closed);
            last_activity = Instant::now();
        }

        if open.is_none() && last_activity.elapsed() >= watchdog {
            // No producer can queue a command between the last check
            // and shutdown. Handle any admitted batch in FIFO order.
            let guard = shared.admission.lock().unwrap();
            if let Ok(cmd) = cmd_rx.try_recv() {
                pending = Some(cmd);
                continue;
            }
            shared.alive.store(false, Ordering::Relaxed);
            drop(guard);
            source.stop();
            return;
        }
        if !got_audio {
            std::thread::sleep(IDLE_POLL);
        }
    }
}
