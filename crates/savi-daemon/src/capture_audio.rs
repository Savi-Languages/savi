//! SV-18: daemon-side audio recording for browser capture sessions.
//!
//! The extension used to record tab audio itself (tabCapture + MediaRecorder)
//! and POST webm chunks; that fought the tabCapture user-gesture requirement
//! and fullscreen. Now the daemon records through its own [`CaptureSource`]
//! (the per-process browser tap) and the extension only sends *playback
//! state*: segment-start/segment-end ops carrying media time + rate. This
//! module slices the live tap stream into media-time-keyed wav segment files
//! that drop into the existing `CaptureManager` → `plan_stitch` pipeline
//! exactly like the webm chunks did — the tap hears the browser's (possibly
//! rate-shifted) output in wall-clock time just as MediaRecorder did, so the
//! downstream `atempo(1/rate)` math is unchanged.
//!
//! One recording at a time (one system, one tap). Samples arriving while no
//! segment is open are dropped immediately — bounded memory across multi-hour
//! sessions, and pause/seek gaps never enter the audio. An inactivity
//! watchdog stops the tap after [`WATCHDOG`] without an open segment or a
//! command; the routes re-arm it on the next op.
//!
//! Three protections against a client that stops talking, which is the failure
//! that silently ruined real captures:
//!
//! - a `Begin` repeating the segment already open is a NO-OP, so the client
//!   can re-assert it every few seconds without truncating the wav;
//! - an open segment whose client has said nothing for [`SEGMENT_LIVENESS`] is
//!   CLOSED rather than recorded into indefinitely — a client that has never
//!   sent a keepalive gets [`UNPROVEN_LIVENESS_FACTOR`] times as long, but is
//!   no longer exempt: exempting it made the segment un-closeable and so the
//!   capture immortal, which wedged the one tap for good;
//! - a `Begin` for a segment that has already CLOSED is refused, because
//!   `WavWriter::create` truncates: honouring a late keepalive for a segment
//!   the liveness timeout just closed would wipe the audio it had banked.
//!
//! The engine is in-memory only, so it is not the authority on whether a
//! session should be recording — `CaptureManager::audio_hint` is, and it is
//! persisted. See `post_capture_playback_state`.

mod wav;
mod worker;

pub use wav::WavWriter;
pub(crate) use wav::WAV_HEADER_BYTES;
pub use worker::remedy_for;
use worker::run_loop;

use std::io::{Seek, SeekFrom, Write};

use std::path::{Path, PathBuf};

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::mpsc::{Receiver, Sender, TryRecvError};

use std::sync::{Arc, Mutex};

use std::time::{Duration, Instant};

use crate::tap::{CaptureError, CaptureSource};

// ── Wire ops (the extension's SaviSegmentOp, verbatim) ───────────────────

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(tag = "op")]
pub enum WireSegmentOp {
    #[serde(rename = "segment-start")]
    Start { segment: WireSegmentMeta },
    #[serde(rename = "segment-end")]
    End,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireSegmentMeta {
    pub segment_id: String,
    pub media_time_ms: i64,
    pub rate: f32,
}

// ── Incremental wav writer ───────────────────────────────────────────────

/// Stop the tap after this long with no open segment and no commands (user
/// paused and walked away). The session stays resumable — the next
/// playback-state op re-arms the engine through the routes.
const WATCHDOG: Duration = Duration::from_secs(600);

/// How long an OPEN segment may go without a word from the client before the
/// recorder assumes the client is gone and closes it.
///
/// The client re-asserts its open segment every 5 s (0.33.0), so silence for a
/// full minute means it has stopped talking: the tab closed, the extension was
/// reloaded, the page navigated away. Without this the tap records into that
/// abandoned segment until the session is finished — and because a take's
/// coverage is `media_start + audio_ms * rate`, every one of those minutes is
/// then claimed as covered audio.
///
/// Armed ADAPTIVELY: see `keepalive_protocol` in the run loop. A client that
/// has never sent a keepalive gets [`UNPROVEN_LIVENESS_FACTOR`] times as long
/// rather than being exempt, so an older extension paired with a newer daemon
/// is not chopped a minute in — but is not immortal either.
const SEGMENT_LIVENESS: Duration = Duration::from_secs(60);

/// How much longer a client that has never sent a keepalive may go silent
/// before its open segment is closed anyway.
///
/// This was once "never", and never is a hole: the liveness timeout is the only
/// thing that can set `open` back to `None`, and the watchdog below only fires
/// while `open.is_none()`. A capture whose client vanished before it ever
/// repeated a segment therefore kept an open segment forever, and — since the
/// tap keeps delivering samples long after the client is gone — refreshed
/// `last_activity` on every poll, so the watchdog could not fire either. The
/// result was a recording that never died and, because the engine allows one
/// live capture at a time, a daemon that refused every later `capture/start`
/// with "another capture is recording audio" until it was restarted. A Netflix
/// hover-preview was enough to trigger it.
const UNPROVEN_LIVENESS_FACTOR: u32 = 10;

/// How long the live capture's client must have been silent before a DIFFERENT
/// capture is allowed to take the tap from it.
///
/// One tap, one recording — so the arrival of a second `capture/start` is a
/// genuine conflict, and the older claim usually wins. But a client that has
/// said nothing for a full minute has almost certainly gone (the same
/// reasoning as [`SEGMENT_LIVENESS`]), and refusing the user's real episode in
/// favour of a corpse is the worse of the two failures.
const PREEMPT_AFTER: Duration = Duration::from_secs(60);

const IDLE_POLL: Duration = Duration::from_millis(20);

/// Called on the engine thread whenever a segment's wav file closes:
/// `(segment_id, file_bytes)`. The routes hand in a closure that records the
/// size into the `CaptureManager` manifest.
pub type SegmentClosed = Arc<dyn Fn(&str, u64) + Send + Sync>;

/// An op resolved by the route layer: the wire op plus the file path the
/// `CaptureManager` assigned to the segment.
pub enum EngineOp {
    Begin { segment_id: String, path: PathBuf },
    End,
}

pub struct OpsOutcome {
    /// Accepted cursor, read under the same lock as the sequence decision.
    /// None when this capture has no live engine to admit the batch.
    pub last_seq: Option<u64>,
    /// False for a stale batch or when the engine has no matching capture.
    pub applied: bool,
    /// The tap is live and consuming (false after the watchdog fired or the
    /// engine was never started for this capture).
    pub recording: bool,
}

impl OpsOutcome {
    fn off() -> Self {
        Self {
            last_seq: None,
            applied: false,
            recording: false,
        }
    }
}

enum Cmd {
    Begin {
        segment_id: String,
        path: PathBuf,
    },
    End,
    Stop,
    #[cfg(test)]
    Barrier(Sender<()>),
}

struct Shared {
    alive: AtomicBool,
    // Batch admission and the watchdog's final queue check must agree.
    admission: Mutex<()>,
    /// When the CLIENT last said anything about segments — published off the
    /// engine thread so `start_with_timeouts` can tell a live recording from
    /// an abandoned one without waiting for a timeout to notice.
    last_client_op: Mutex<Instant>,
    source_app: Mutex<Option<String>>,
    /// The segment the recorder currently has open — published so the routes
    /// can tell the client what is ACTUALLY being recorded. Without it the
    /// client cannot discover that a segment it believes open was closed
    /// underneath it, and goes on re-asserting a dead one.
    open_segment: Mutex<Option<String>>,
}

impl Shared {
    fn touch_client(&self) {
        *self.last_client_op.lock().unwrap() = Instant::now();
    }

    fn client_silent_for(&self) -> Duration {
        self.last_client_op.lock().unwrap().elapsed()
    }
}

/// Segment ids that have been closed and must never be re-opened.
type Retired = Arc<Mutex<std::collections::HashSet<String>>>;

struct Active {
    capture_id: String,
    cmd_tx: Sender<Cmd>,
    shared: Arc<Shared>,
    /// Joined when this capture is preempted, so the old tap has actually let
    /// go of the device before the replacement opens it. Two WASAPI/Core Audio
    /// clients briefly sharing one endpoint is exactly the race that makes a
    /// takeover fail on the platform it was meant to fix.
    thread: Option<std::thread::JoinHandle<()>>,
    last_seq: u64,
    /// Shared with the engine thread and PRESERVED across a re-arm, like
    /// `last_seq`. A watchdog stop spawns a fresh thread; if the retired set
    /// went with the old one, the client's next keepalive for a
    /// already-closed segment would re-open — and truncate — a wav that
    /// already holds audio, which is the failure the set exists to prevent.
    retired: Retired,
}

impl Active {
    // Keep the engine reserved until the WAV header and close callback
    // have completed. The caller must not hold the session mutex here.
    fn stop_and_join(mut self) {
        let _ = self.cmd_tx.send(Cmd::Stop);
        self.join_thread();
    }

    fn join_thread(&mut self) {
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

/// One engine per daemon (held on `AppState`); one live recording at a time.
#[derive(Default)]
pub struct AudioEngine {
    inner: Mutex<Option<Active>>,
    /// User-facing alerts for writes that FAIL. Unset in tests and in a
    /// headless daemon; the run loop then only logs.
    fault: Mutex<Option<crate::FaultSink>>,
}

impl AudioEngine {
    pub fn new() -> Self {
        Self::default()
    }

    /// Where "this capture cannot write" is announced. Set once by
    /// `AppState::set_fault_sink`; already rate-limited when it arrives.
    pub fn set_fault_sink(&self, sink: crate::FaultSink) {
        *self.fault.lock().unwrap() = Some(sink);
    }

    /// Start recording for `capture_id` with the given source. Idempotent for
    /// the same capture while its tap is live; `Unavailable` when a different
    /// capture is recording (one tap per system). Restarting the same capture
    /// after a watchdog stop preserves its seq counter, so replayed op
    /// batches stay dropped across the re-arm.
    ///
    /// The caller supplies the source, so the engine keeps no browser hint of
    /// its own: the session's persisted hint (`CaptureManager::audio_hint`) is
    /// the single answer to "should this be recording, and off what?", and it
    /// survives the restarts the engine does not.
    pub fn start(
        &self,
        capture_id: &str,
        source: Box<dyn CaptureSource>,
        on_segment_closed: SegmentClosed,
    ) -> Result<(), CaptureError> {
        self.start_with_timeouts(
            capture_id,
            source,
            on_segment_closed,
            WATCHDOG,
            SEGMENT_LIVENESS,
            PREEMPT_AFTER,
        )
    }

    /// Start, taking the tap from whatever currently holds it.
    ///
    /// For an EXPLICIT `capture/start` only. That call means a person just
    /// opened something to watch, which is the strongest statement of intent
    /// the daemon ever gets, and it must outrank a background keepalive from a
    /// tab nobody is looking at. Deciding otherwise is what left a fresh
    /// Netflix page refused with "another capture is recording audio" while a
    /// stale session — often from before the daemon restarted — sat on the one
    /// tap.
    ///
    /// Nothing is lost by yielding: preemption sends Stop, which closes the
    /// displaced session's open segment and banks the audio it had.
    pub fn start_taking_over(
        &self,
        capture_id: &str,
        source: Box<dyn CaptureSource>,
        on_segment_closed: SegmentClosed,
    ) -> Result<(), CaptureError> {
        self.start_with_timeouts(
            capture_id,
            source,
            on_segment_closed,
            WATCHDOG,
            SEGMENT_LIVENESS,
            Duration::ZERO,
        )
    }

    /// Which capture holds the tap right now, if any.
    ///
    /// `status(id)` cannot answer this: it filters by id, so it returns "not
    /// recording" both when nothing is and when SOMETHING ELSE is. A caller
    /// that re-arms on that answer does not re-arm an idle tap — it tries to
    /// take a live one away from whoever is using it.
    pub fn live_capture_id(&self) -> Option<String> {
        let inner = self.inner.lock().unwrap();
        inner
            .as_ref()
            .filter(|a| a.shared.alive.load(Ordering::Relaxed))
            .map(|a| a.capture_id.clone())
    }

    #[cfg(test)]
    fn start_with_watchdog(
        &self,
        capture_id: &str,
        source: Box<dyn CaptureSource>,
        on_segment_closed: SegmentClosed,
        watchdog: Duration,
    ) -> Result<(), CaptureError> {
        self.start_with_timeouts(
            capture_id,
            source,
            on_segment_closed,
            watchdog,
            SEGMENT_LIVENESS,
            PREEMPT_AFTER,
        )
    }

    fn start_with_timeouts(
        &self,
        capture_id: &str,
        mut source: Box<dyn CaptureSource>,
        on_segment_closed: SegmentClosed,
        watchdog: Duration,
        liveness: Duration,
        preempt_after: Duration,
    ) -> Result<(), CaptureError> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(active) = inner.as_ref() {
            if active.shared.alive.load(Ordering::Relaxed) {
                if active.capture_id == capture_id {
                    return Ok(());
                }
                let silent = active.shared.client_silent_for();
                if silent < preempt_after {
                    return Err(CaptureError::Unavailable(
                        "another capture is recording audio".into(),
                    ));
                }
                // Abandoned, so take the tap rather than refuse the new one.
                eprintln!(
                    "savi: capture {} has been silent for {}s — handing the \
                     tap \
                         to {}",
                    active.capture_id,
                    silent.as_secs(),
                    capture_id,
                );
                let active = inner.take().expect("checked above");
                // Stop closes the open segment, so the audio recorded before
                // the client vanished is banked rather than discarded.
                active.stop_and_join();
            }
        }
        if let Some(previous) = inner.as_mut() {
            // The watchdog publishes idle before releasing focus. Its stop
            // must finish before a replacement acquires the same hub.
            previous.join_thread();
        }
        // Both survive a re-arm for the same capture: the seq counter so
        // replayed batches stay dropped, and the retired set so a segment
        // closed before the watchdog can't be re-opened (and truncated) after.
        let (preserved_seq, preserved_retired) = match inner.as_ref() {
            Some(active) if active.capture_id == capture_id => {
                (active.last_seq, active.retired.clone())
            }
            _ => (0, Retired::default()),
        };

        source.start()?;
        let (cmd_tx, cmd_rx) = std::sync::mpsc::channel();
        let shared = Arc::new(Shared {
            alive: AtomicBool::new(true),
            admission: Mutex::new(()),
            last_client_op: Mutex::new(Instant::now()),
            source_app: Mutex::new(None),
            open_segment: Mutex::new(None),
        });
        let thread_shared = shared.clone();
        let thread_retired = preserved_retired.clone();
        let thread_fault = self.fault.lock().unwrap().clone();
        let thread = std::thread::Builder::new()
            .name("savi-capture-audio".into())
            .spawn(move || {
                run_loop(
                    source,
                    cmd_rx,
                    thread_shared,
                    thread_retired,
                    thread_fault,
                    on_segment_closed,
                    watchdog,
                    liveness,
                )
            })
            .map_err(|e| {
                CaptureError::Unavailable(format!(
                    "audio thread spawn failed: {e}"
                ))
            })?;

        *inner = Some(Active {
            capture_id: capture_id.to_string(),
            cmd_tx,
            shared,
            thread: Some(thread),
            last_seq: preserved_seq,
            retired: preserved_retired,
        });
        Ok(())
    }

    /// The segment the recorder currently has open for `capture_id` — `None`
    /// when nothing is open, this capture is not the live one, or the engine
    /// has no recording at all.
    ///
    /// This is what `playback-state` hands back as `openSegment`, and it is the
    /// client's only way to notice that the segment it keeps re-asserting was
    /// closed underneath it (liveness timeout, refused re-open). Without it the
    /// client waits for its next real boundary — a pause or seek that may be
    /// many minutes away — before anything is recorded again.
    pub fn open_segment(&self, capture_id: &str) -> Option<String> {
        let inner = self.inner.lock().unwrap();
        inner
            .as_ref()
            .filter(|a| a.capture_id == capture_id)
            .and_then(|a| a.shared.open_segment.lock().unwrap().clone())
    }

    /// Apply a playback-state batch. `seq` must be strictly increasing per
    /// capture; stale batches are dropped whole (idempotent against HTTP
    /// reordering/retries).
    #[cfg(test)]
    pub fn apply_ops(
        &self,
        capture_id: &str,
        seq: u64,
        ops: impl IntoIterator<Item = EngineOp>,
    ) -> OpsOutcome {
        self.try_apply_ops(capture_id, seq, || Ok(ops)).unwrap()
    }

    #[cfg(test)]
    pub(crate) fn wait_for_commands(&self, capture_id: &str) {
        let (ready, processed) = std::sync::mpsc::channel();
        {
            let inner = self.inner.lock().unwrap();
            let active = inner.as_ref().unwrap();
            assert_eq!(active.capture_id, capture_id);
            active.cmd_tx.send(Cmd::Barrier(ready)).unwrap();
        }
        processed.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    /// Register files only after admission, under the same engine lock as
    /// dispatch. A failed registration leaves the sequence retryable.
    pub fn try_apply_ops<I: IntoIterator<Item = EngineOp>>(
        &self,
        capture_id: &str,
        seq: u64,
        prepare: impl FnOnce() -> Result<I, crate::capture::CaptureError>,
    ) -> Result<OpsOutcome, crate::capture::CaptureError> {
        let mut inner = self.inner.lock().unwrap();
        let Some(active) =
            inner.as_mut().filter(|a| a.capture_id == capture_id)
        else {
            return Ok(OpsOutcome::off());
        };
        let _admission = active.shared.admission.lock().unwrap();
        if !active.shared.alive.load(Ordering::Relaxed) {
            return Ok(OpsOutcome::off());
        }
        if seq <= active.last_seq {
            return Ok(OpsOutcome {
                last_seq: Some(active.last_seq),
                applied: false,
                recording: active.shared.alive.load(Ordering::Relaxed),
            });
        }
        let ops = prepare()?;
        for op in ops {
            let cmd = match op {
                EngineOp::Begin { segment_id, path } => {
                    Cmd::Begin { segment_id, path }
                }
                EngineOp::End => Cmd::End,
            };
            if active.cmd_tx.send(cmd).is_err() {
                active.shared.alive.store(false, Ordering::Relaxed);
                return Ok(OpsOutcome::off());
            }
        }
        active.last_seq = seq;
        Ok(OpsOutcome {
            last_seq: Some(active.last_seq),
            applied: true,
            recording: active.shared.alive.load(Ordering::Relaxed),
        })
    }

    /// Whether the tap is live for `capture_id`, and what it is tapping.
    pub fn status(&self, capture_id: &str) -> (bool, Option<String>) {
        let inner = self.inner.lock().unwrap();
        match inner.as_ref().filter(|a| a.capture_id == capture_id) {
            Some(active) => (
                active.shared.alive.load(Ordering::Relaxed),
                active.shared.source_app.lock().unwrap().clone(),
            ),
            None => (false, None),
        }
    }

    /// Stop and forget the recording for `capture_id` (capture finish). Any
    /// open segment is closed (and reported) on the way out.
    pub fn stop(&self, capture_id: &str) {
        let mut inner = self.inner.lock().unwrap();
        if inner.as_ref().is_some_and(|a| a.capture_id == capture_id) {
            inner.take().expect("checked above").stop_and_join();
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
