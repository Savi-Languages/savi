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

/// Bytes of audio data between size patches: ~5 s at 48 kHz mono i16. ffmpeg
/// tolerates a stale RIFF size, so a daemon crash mid-segment still leaves a
/// decodable file — the same crash posture the webm append path had.
const PATCH_EVERY_BYTES: u64 = 480_000;

pub(crate) const WAV_HEADER_BYTES: u64 = 44;

/// Minimal mono 16-bit PCM wav writer with incrementally-patched sizes.
/// Mono i16 halves disk versus f32 (~345 MB/h at 48 kHz); the working files
/// are temporaries deleted at capture finish.
pub struct WavWriter {
    file: std::fs::File,
    data_bytes: u64,
    since_patch: u64,
}

impl WavWriter {
    pub fn create(path: &Path, sample_rate_hz: u32) -> std::io::Result<Self> {
        let mut file = match std::fs::File::create_new(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let file =
                    std::fs::OpenOptions::new().write(true).open(path)?;
                if file.metadata()?.len() != 0 {
                    return Err(e);
                }
                file
            }
            Err(e) => return Err(e),
        };
        let byte_rate = sample_rate_hz * 2; // mono, 2 bytes/sample
        let mut header = Vec::with_capacity(WAV_HEADER_BYTES as usize);
        header.extend_from_slice(b"RIFF");
        header.extend_from_slice(&0u32.to_le_bytes()); // riff size, patched
        header.extend_from_slice(b"WAVE");
        header.extend_from_slice(b"fmt ");
        header.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
        header.extend_from_slice(&1u16.to_le_bytes()); // PCM
        header.extend_from_slice(&1u16.to_le_bytes()); // mono
        header.extend_from_slice(&sample_rate_hz.to_le_bytes());
        header.extend_from_slice(&byte_rate.to_le_bytes());
        header.extend_from_slice(&2u16.to_le_bytes()); // block align
        header.extend_from_slice(&16u16.to_le_bytes()); // bits/sample
        header.extend_from_slice(b"data");
        header.extend_from_slice(&0u32.to_le_bytes()); // data size, patched
        file.write_all(&header)?;
        Ok(Self {
            file,
            data_bytes: 0,
            since_patch: 0,
        })
    }

    pub fn append(&mut self, samples: &[f32]) -> std::io::Result<()> {
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for s in samples {
            let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        self.file.write_all(&bytes)?;
        self.data_bytes += bytes.len() as u64;
        self.since_patch += bytes.len() as u64;
        if self.since_patch >= PATCH_EVERY_BYTES {
            self.patch_sizes()?;
        }
        Ok(())
    }

    fn patch_sizes(&mut self) -> std::io::Result<()> {
        let riff = (self.data_bytes + WAV_HEADER_BYTES - 8) as u32;
        let data = self.data_bytes as u32;
        self.file.seek(SeekFrom::Start(4))?;
        self.file.write_all(&riff.to_le_bytes())?;
        self.file.seek(SeekFrom::Start(40))?;
        self.file.write_all(&data.to_le_bytes())?;
        self.file.seek(SeekFrom::End(0))?;
        self.since_patch = 0;
        Ok(())
    }

    /// Patch final sizes and close. Returns the file's total byte size.
    pub fn finalize(mut self) -> std::io::Result<u64> {
        self.patch_sizes()?;
        self.file.flush()?;
        Ok(WAV_HEADER_BYTES + self.data_bytes)
    }
}

// ── The engine ───────────────────────────────────────────────────────────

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

fn run_loop(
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tap::AudioChunk;

    /// Emits a 100-sample chunk on every poll, forever — deterministic
    /// stand-in for the tap in slicing tests.
    pub(crate) struct EndlessSource {
        pub(crate) running: bool,
    }

    impl CaptureSource for EndlessSource {
        fn name(&self) -> &'static str {
            "endless"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            self.running = true;
            Ok(())
        }
        fn stop(&mut self) {
            self.running = false;
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            if !self.running {
                return None;
            }
            Some(AudioChunk {
                samples: vec![0.25; 100],
                sample_rate_hz: 16_000,
                source_app: Some("com.google.Chrome.helper".into()),
                captured_at_ms: 0,
            })
        }
    }

    /// Emits well-formed chunks of DIGITAL SILENCE, forever — a Core Audio tap
    /// created without the system-audio recording permission. It does not fail;
    /// it succeeds and hands back zeros, which is what made this failure mode
    /// invisible until an episode was already lost.
    struct SilentSource {
        running: bool,
    }

    impl CaptureSource for SilentSource {
        fn name(&self) -> &'static str {
            "silent"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            self.running = true;
            Ok(())
        }
        fn stop(&mut self) {
            self.running = false;
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            if !self.running {
                return None;
            }
            // A full second per poll, so the 30s grace is reached promptly.
            Some(AudioChunk {
                samples: vec![0.0; 16_000],
                sample_rate_hz: 16_000,
                source_app: Some("com.google.Chrome.helper".into()),
                captured_at_ms: 0,
            })
        }
    }

    /// A source whose start() always fails — an OS with no adapter, a macOS
    /// older than 14.4, a Windows older than build 20348, or a denied
    /// permission. All of them arrive here as the same `Unavailable`.
    struct DeadSource;

    impl CaptureSource for DeadSource {
        fn name(&self) -> &'static str {
            "dead"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            Err(CaptureError::Unavailable("nope".into()))
        }
        fn stop(&mut self) {}
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            None
        }
    }

    fn wait_for<F: Fn() -> bool>(what: &str, cond: F) {
        // Generous: under a cold-build test run the engine thread can be
        // starved for whole seconds.
        let deadline = Instant::now() + Duration::from_secs(15);
        while !cond() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn wav_writer_keeps_existing_samples_and_initializes_empty_placeholders() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s0.wav");
        std::fs::File::create(&path).unwrap();
        let mut writer = WavWriter::create(&path, 16_000).unwrap();
        writer.append(&[0.25, 0.5]).unwrap();
        writer.finalize().unwrap();
        let banked = std::fs::read(&path).unwrap();

        assert_eq!(
            WavWriter::create(&path, 16_000).err().unwrap().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(std::fs::read(path).unwrap(), banked);
    }

    #[test]
    fn wav_writer_produces_a_valid_header_and_sizes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seg.wav");
        let mut writer = WavWriter::create(&path, 16_000).unwrap();
        // clamps the last two
        writer.append(&[0.0, 0.5, -0.5, 1.5, -1.5]).unwrap();
        let total = writer.finalize().unwrap();
        assert_eq!(total, 44 + 10);

        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len() as u64, total);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(
            u32::from_le_bytes(bytes[4..8].try_into().unwrap()),
            36 + 10
        );
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            16_000
        );
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 10);
        // Samples: 0, half, -half, clamped max, clamped min.
        let s = |i: usize| {
            i16::from_le_bytes(
                bytes[44 + i * 2..46 + i * 2].try_into().unwrap(),
            )
        };
        assert_eq!(s(0), 0);
        assert_eq!(s(1), (0.5f32 * i16::MAX as f32).round() as i16);
        assert_eq!(s(3), i16::MAX);
        assert_eq!(s(4), -i16::MAX);
    }

    #[test]
    fn engine_writes_only_inside_open_segments_and_reports_closes() {
        let dir = tempfile::tempdir().unwrap();
        let engine = AudioEngine::new();
        let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
        let closed_in = closed.clone();
        let on_closed: SegmentClosed = Arc::new(move |id, bytes| {
            closed_in.lock().unwrap().push((id.to_string(), bytes))
        });

        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                on_closed,
            )
            .unwrap();

        let s1 = dir.path().join("s1.wav");
        let out = engine.apply_ops(
            "cap1",
            1,
            [EngineOp::Begin {
                segment_id: "s1".into(),
                path: s1.clone(),
            }],
        );
        assert!(out.applied && out.recording);

        wait_for("s1.wav to grow", || {
            s1.exists() && std::fs::metadata(&s1).unwrap().len() > 44
        });

        // A new Begin implicitly closes s1 (self-healing lost segment-end).
        let s2 = dir.path().join("s2.wav");
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    2,
                    [EngineOp::Begin {
                        segment_id: "s2".into(),
                        path: s2.clone(),
                    }],
                )
                .applied
        );
        wait_for("s1 close report", || !closed.lock().unwrap().is_empty());
        {
            let closed = closed.lock().unwrap();
            assert_eq!(closed[0].0, "s1");
            assert_eq!(closed[0].1, std::fs::metadata(&s1).unwrap().len());
            assert!(closed[0].1 > 44);
        }

        // End closes s2; further audio is dropped (no third file, no growth).
        assert!(engine.apply_ops("cap1", 3, [EngineOp::End]).applied);
        wait_for("s2 close report", || closed.lock().unwrap().len() == 2);
        let s2_size = std::fs::metadata(&s2).unwrap().len();
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(
            std::fs::metadata(&s2).unwrap().len(),
            s2_size,
            "no writes after End"
        );

        let (alive, source_app) = engine.status("cap1");
        assert!(alive);
        assert_eq!(source_app.as_deref(), Some("com.google.Chrome.helper"));

        engine.stop("cap1");
        assert_eq!(engine.status("cap1"), (false, None));
    }

    #[test]
    fn stop_waits_for_the_segment_close_callback() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().unwrap();
        let engine = Arc::new(AudioEngine::new());
        let (entered, closing) = mpsc::channel();
        let (release, wait) = mpsc::channel();
        let wait = Mutex::new(wait);
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(move |_, _| {
                    entered.send(()).unwrap();
                    wait.lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(10))
                        .unwrap();
                }),
            )
            .unwrap();
        let path = dir.path().join("s0.wav");
        engine.apply_ops(
            "cap1",
            1,
            [EngineOp::Begin {
                segment_id: "s0".into(),
                path: path.clone(),
            }],
        );
        wait_for("audio", || {
            std::fs::metadata(&path).is_ok_and(|m| m.len() > 44)
        });
        let (done, stopped) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            engine.stop("cap1");
            done.send(()).unwrap();
        });
        closing.recv_timeout(Duration::from_secs(10)).unwrap();
        let early = stopped.recv_timeout(Duration::from_millis(200));
        release.send(()).unwrap();
        worker.join().unwrap();
        assert!(matches!(early, Err(mpsc::RecvTimeoutError::Timeout)));
    }

    #[test]
    fn stale_seq_batches_are_dropped_whole() {
        let dir = tempfile::tempdir().unwrap();
        let engine = AudioEngine::new();
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();

        assert!(engine.apply_ops("cap1", 5, [EngineOp::End]).applied);
        let replay = engine.apply_ops(
            "cap1",
            5,
            [EngineOp::Begin {
                segment_id: "sx".into(),
                path: dir.path().join("sx.wav"),
            }],
        );
        assert!(!replay.applied, "same seq must be dropped");
        assert_eq!(replay.last_seq, Some(5));
        assert!(!engine.apply_ops("cap1", 4, [EngineOp::End]).applied);
        assert!(engine.apply_ops("cap1", 6, [EngineOp::End]).applied);

        // Unknown capture id is not applied.
        let unknown = engine.apply_ops("other", 1, [EngineOp::End]);
        assert!(!unknown.applied);
        assert_eq!(unknown.last_seq, None);
        engine.stop("cap1");
    }

    /// A client that never sent a keepalive must still lose an abandoned
    /// segment. It used to be exempt, and that exemption was the bug: the
    /// liveness timeout is the only thing that can set `open` back to `None`,
    /// the watchdog only fires while `open.is_none()`, and the tap refreshes
    /// `last_activity` forever — so the capture never died and the single tap
    /// stayed wedged until the daemon restarted.
    #[test]
    fn an_unproven_client_still_loses_its_abandoned_segment() {
        let dir = tempfile::tempdir().unwrap();
        let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, _b: u64| {
                closed.lock().unwrap().push(id.to_string())
            })
        };
        let engine = AudioEngine::new();
        engine
            .start_with_timeouts(
                "cap1",
                Box::new(EndlessSource { running: false }),
                sink,
                // The watchdog must comfortably outlast the time it takes the
                // engine thread to pick up the Begin below. Too tight and a
                // loaded CI runner retires the capture BEFORE the segment ever
                // opens, and then nothing closes and the wait below hangs to
                // its full timeout — a flake that looks nothing like its cause.
                Duration::from_secs(2),
                Duration::from_millis(50),
                Duration::from_secs(60),
            )
            .unwrap();
        // ONE segment-start and then silence — never repeated, so the
        // keepalive protocol is never proven.
        engine.apply_ops(
            "cap1",
            1,
            [EngineOp::Begin {
                segment_id: "s0".into(),
                path: dir.path().join("s0.wav"),
            }],
        );
        wait_for("the abandoned segment to close", || {
            !closed.lock().unwrap().is_empty()
        });
        // The CONSEQUENCE is the point: with nothing open the watchdog can
        // finally fire, the tap is released, and the next capture can have it.
        // Previously this never happened, so one stray preview wedged the
        // daemon until restart.
        wait_for("the watchdog to retire the capture", || {
            !engine.status("cap1").0
        });
        engine
            .start(
                "next",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .expect("the tap is free again");
        engine.stop("next");
    }

    /// An explicit `capture/start` outranks whatever holds the tap, however
    /// recently that one spoke.
    ///
    /// The reported case: a fresh daemon, a Netflix watch page opened directly,
    /// and "another capture is recording audio" anyway. The holder was a
    /// session restored from disk whose extension was still sending
    /// keepalives — perfectly alive by the silence rule, and still not the
    /// thing being watched. Waiting PREEMPT_AFTER for a client that keeps
    /// talking means waiting forever.
    #[test]
    fn an_explicit_start_takes_the_tap_from_a_live_capture() {
        let engine = AudioEngine::new();
        engine
            .start(
                "stale",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert_eq!(engine.live_capture_id().as_deref(), Some("stale"));

        // The ordinary path still refuses — one tap, and a live capture is not
        // to be stolen by a background re-arm.
        assert!(engine
            .start(
                "episode",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {})
            )
            .is_err());

        // The deliberate one takes it.
        engine
            .start_taking_over(
                "episode",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .expect("an explicit start outranks the incumbent");
        assert_eq!(engine.live_capture_id().as_deref(), Some("episode"));
        assert!(
            !engine.status("stale").0,
            "the displaced capture is no longer live"
        );
        engine.stop("episode");
    }

    /// `status(id)` answers "is THIS one recording"; the re-arm path needs
    /// "is ANYTHING recording", and conflating the two is what made every
    /// stale session fight the live one on every keepalive.
    #[test]
    fn live_capture_id_distinguishes_idle_from_busy_elsewhere() {
        let engine = AudioEngine::new();
        assert_eq!(engine.live_capture_id(), None, "idle");

        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert_eq!(engine.live_capture_id().as_deref(), Some("cap1"));
        // The distinction the routes turn on: cap2 is not recording, but the
        // tap is NOT free either.
        assert!(!engine.status("cap2").0);
        assert!(engine.live_capture_id().is_some());

        engine.stop("cap1");
        assert_eq!(engine.live_capture_id(), None, "free again once it stops");
    }

    /// The user's real episode must not be refused in favour of a corpse — a
    /// Netflix hover-preview that started a capture and vanished.
    #[test]
    fn an_abandoned_capture_hands_the_tap_to_the_next_one() {
        let engine = AudioEngine::new();
        engine
            .start_with_timeouts(
                "preview",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
                Duration::from_secs(600),
                Duration::from_secs(60),
                // Already past the preemption threshold the moment it starts.
                Duration::ZERO,
            )
            .unwrap();
        assert!(engine.status("preview").0, "the preview holds the tap");

        engine
            .start_with_timeouts(
                "episode",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
                Duration::from_secs(600),
                Duration::from_secs(60),
                Duration::ZERO,
            )
            .expect("an abandoned capture must yield the tap");
        assert!(engine.status("episode").0, "the episode is recording");
        assert!(
            !engine.status("preview").0,
            "the preview is no longer the live capture"
        );
        engine.stop("episode");
    }

    #[test]
    fn one_recording_at_a_time_and_idempotent_restart() {
        let engine = AudioEngine::new();
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        // Same capture → idempotent.
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        // A different capture is rejected while cap1 is live.
        let err = engine.start(
            "cap2",
            Box::new(EndlessSource { running: false }),
            Arc::new(|_, _| {}),
        );
        assert!(err.is_err());
        engine.stop("cap1");
        // After stop, another capture can record.
        engine
            .start(
                "cap2",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        engine.stop("cap2");
    }

    #[test]
    fn failed_source_start_propagates_and_leaves_engine_free() {
        let engine = AudioEngine::new();
        assert!(engine
            .start("cap1", Box::new(DeadSource), Arc::new(|_, _| {}))
            .is_err());
        // The failure did not claim the engine slot.
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        engine.stop("cap1");
    }

    #[test]
    fn watchdog_stops_the_tap_when_nothing_is_open() {
        let engine = AudioEngine::new();
        engine
            .start_with_watchdog(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
                Duration::from_millis(50),
            )
            .unwrap();
        wait_for("watchdog to fire", || !engine.status("cap1").0);
        // A fresh start re-arms the same capture.
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert!(engine.status("cap1").0);
        engine.stop("cap1");
    }

    #[test]
    fn capture_replacement_waits_for_watchdog_to_release_focus() {
        use std::sync::mpsc;

        struct FocusSource {
            focus: Arc<AtomicBool>,
            stopping: Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>,
            started: Option<mpsc::Sender<()>>,
        }
        impl CaptureSource for FocusSource {
            fn name(&self) -> &'static str {
                "focus test"
            }
            fn start(&mut self) -> Result<(), CaptureError> {
                self.focus.store(true, Ordering::Relaxed);
                if let Some(started) = self.started.take() {
                    started.send(()).unwrap();
                }
                Ok(())
            }
            fn stop(&mut self) {
                if let Some((stopping, resume)) = self.stopping.take() {
                    stopping.send(()).unwrap();
                    resume.recv_timeout(Duration::from_secs(5)).unwrap();
                }
                self.focus.store(false, Ordering::Relaxed);
            }
            fn poll_chunk(&mut self) -> Option<AudioChunk> {
                self.focus.load(Ordering::Relaxed).then(|| AudioChunk {
                    samples: vec![0.25; 100],
                    sample_rate_hz: 16_000,
                    source_app: None,
                    captured_at_ms: 0,
                })
            }
        }

        let (stopping, waiting) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let (started, replacement_started) = mpsc::channel();
        let engine = Arc::new(AudioEngine::new());
        let focus = Arc::new(AtomicBool::new(false));
        engine
            .start_with_watchdog(
                "cap1",
                Box::new(FocusSource {
                    focus: focus.clone(),
                    stopping: Some((stopping, resume)),
                    started: None,
                }),
                Arc::new(|_, _| {}),
                Duration::from_millis(20),
            )
            .unwrap();
        waiting.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!engine.status("cap1").0);
        let replacer = engine.clone();
        let replacement = std::thread::spawn(move || {
            replacer
                .start(
                    "cap1",
                    Box::new(FocusSource {
                        focus,
                        stopping: None,
                        started: Some(started),
                    }),
                    Arc::new(|_, _| {}),
                )
                .unwrap();
        });
        let early =
            replacement_started.recv_timeout(Duration::from_millis(100));
        release.send(()).unwrap();
        replacement.join().unwrap();
        assert!(
            early.is_err(),
            "replacement started before focus was released"
        );
        replacement_started
            .recv_timeout(Duration::from_secs(5))
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.wav");
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "new".into(),
                        path: path.clone(),
                    }]
                )
                .applied
        );
        wait_for("replacement to record after focus handoff", || {
            path.metadata()
                .is_ok_and(|meta| meta.len() > WAV_HEADER_BYTES)
        });
        engine.stop("cap1");
    }

    /// Re-asserting the OPEN segment must not disturb it.
    ///
    /// The client repeats its current segment every few seconds so a dropped
    /// op cannot strand the recording — after a lost `segment-start` nothing
    /// further is emitted until the next pause or seek, and one real episode
    /// lost 20 contiguous minutes that way. Treating each keepalive as a fresh
    /// start would close and truncate the wav on every repeat, shredding the
    /// capture into 5-second files: a safety net that destroys what it guards.
    #[test]
    fn re_asserting_the_open_segment_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, _bytes: u64| {
                closed.lock().unwrap().push(id.to_string())
            })
        };
        let engine = AudioEngine::new();
        engine
            .start("cap1", Box::new(EndlessSource { running: false }), sink)
            .unwrap();

        let begin = |seq: u64, id: &str| {
            engine.apply_ops(
                "cap1",
                seq,
                [EngineOp::Begin {
                    segment_id: id.into(),
                    path: dir.path().join(format!("{id}.wav")),
                }],
            )
        };
        assert!(begin(1, "s0").applied);
        // Three keepalives for the same segment.
        assert!(begin(2, "s0").applied);
        assert!(begin(3, "s0").applied);
        assert!(begin(4, "s0").applied);
        wait_for("ops to drain", || engine.status("cap1").0);
        assert!(
            closed.lock().unwrap().is_empty(),
            "a keepalive must not close the segment"
        );

        // A genuinely DIFFERENT segment still implicitly closes the previous
        // one — that is how a lost segment-end self-heals.
        assert!(begin(5, "s1").applied);
        wait_for("s0 to close", || {
            closed.lock().unwrap().iter().any(|id| id == "s0")
        });
        engine.stop("cap1");
    }

    /// An abandoned segment is closed instead of recorded into forever.
    ///
    /// Once the client has shown it sends keepalives, silence means it is
    /// gone — the tab closed, the extension reloaded, the page navigated away.
    /// The tap keeps delivering samples regardless, and every one of those
    /// minutes would be claimed as covered audio by
    /// `media_start + audio_ms * rate`.
    #[test]
    fn an_abandoned_segment_is_closed_once_the_client_goes_quiet() {
        let dir = tempfile::tempdir().unwrap();
        let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, _b: u64| {
                closed.lock().unwrap().push(id.to_string())
            })
        };
        let engine = AudioEngine::new();
        engine
            .start_with_timeouts(
                "cap1",
                Box::new(EndlessSource { running: false }),
                sink,
                Duration::from_secs(600),
                Duration::from_millis(80),
                Duration::from_secs(60),
            )
            .unwrap();

        let begin = |seq: u64, id: &str| {
            engine.apply_ops(
                "cap1",
                seq,
                [EngineOp::Begin {
                    segment_id: id.into(),
                    path: dir.path().join(format!("{id}.wav")),
                }],
            )
        };
        assert!(begin(1, "s0").applied);
        // A keepalive: this is what proves the client speaks the protocol.
        assert!(begin(2, "s0").applied);

        wait_for("the abandoned segment to close", || {
            closed.lock().unwrap().iter().any(|id| id == "s0")
        });
        engine.stop("cap1");
    }

    /// A client that never sends keepalives keeps its OLD behaviour.
    ///
    /// Version skew is real: an older extension paired with a newer daemon
    /// would otherwise have every capture chopped a minute in, which is far
    /// worse than the problem being solved.
    ///
    /// It is a GRACE PERIOD, though, not an exemption. Exempting such a client
    /// outright left its segment permanently open, and since the watchdog only
    /// fires while nothing is open, the capture itself became immortal and held
    /// the single tap until the daemon restarted.
    #[test]
    fn a_client_that_never_keepalives_gets_a_grace_period_not_an_exemption() {
        let dir = tempfile::tempdir().unwrap();
        let closed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, _b: u64| {
                closed.lock().unwrap().push(id.to_string())
            })
        };
        let engine = AudioEngine::new();
        engine
            .start_with_timeouts(
                "cap1",
                Box::new(EndlessSource { running: false }),
                sink,
                Duration::from_secs(600),
                // 100ms liveness → a 1000ms grace, and the sleep below sits at
                // 300ms: comfortably PAST the ordinary window (so the assertion
                // means something) and comfortably SHORT of the grace (so a
                // descheduled CI runner overshooting its sleep does not close
                // the segment and fail a test about it staying open). Margins
                // of ~3x either way; a 2x margin flaked.
                Duration::from_millis(100),
                Duration::from_secs(60),
            )
            .unwrap();
        // One start, never repeated — the pre-0.33.0 client shape.
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: dir.path().join("s0.wav")
                    }],
                )
                .applied
        );

        // Well past the ordinary liveness window, and still recording: this is
        // the version-skew protection, and it must hold.
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            closed.lock().unwrap().is_empty(),
            "a client that never keepalives must not be chopped at the normal \
                 liveness"
        );

        // But not forever. 100ms * 10 = 1000ms, so the grace expires and the
        // abandoned segment is closed like any other.
        wait_for("the grace period to expire", || {
            !closed.lock().unwrap().is_empty()
        });
        assert_eq!(closed.lock().unwrap().as_slice(), ["s0".to_string()]);
        engine.stop("cap1");
    }

    /// A keepalive for a liveness-closed segment must preserve its audio and
    /// timing. The client needs a fresh segment at the current playhead.
    #[test]
    fn re_opening_a_closed_segment_keeps_the_audio_it_already_had() {
        let dir = tempfile::tempdir().unwrap();
        let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, b: u64| {
                closed.lock().unwrap().push((id.to_string(), b))
            })
        };
        let engine = AudioEngine::new();
        engine
            .start_with_timeouts(
                "cap1",
                Box::new(EndlessSource { running: false }),
                sink,
                Duration::from_secs(600),
                Duration::from_millis(80),
                Duration::from_secs(60),
            )
            .unwrap();

        let path = dir.path().join("s0.wav");
        let begin = |seq: u64| {
            engine.apply_ops(
                "cap1",
                seq,
                [EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: path.clone(),
                }],
            )
        };
        assert!(begin(1).applied);
        assert!(begin(2).applied); // a keepalive — arms the liveness timeout

        // The client goes quiet long enough to be declared gone.
        wait_for("the abandoned segment to close", || {
            closed.lock().unwrap().iter().any(|(id, _)| id == "s0")
        });
        let recorded = std::fs::metadata(&path).unwrap().len();
        assert!(
            recorded > WAV_HEADER_BYTES,
            "the segment recorded something before closing"
        );

        // It was not gone after all: the next keepalive re-asserts s0. Give the
        // engine time to act on it — truncation showed up within a poll or two.
        assert!(begin(3).applied);
        std::thread::sleep(Duration::from_millis(120));

        assert!(
            std::fs::metadata(&path).unwrap().len() >= recorded,
            "re-opening s0 truncated it: {} bytes before, {} after",
            recorded,
            std::fs::metadata(&path).unwrap().len(),
        );
        engine.stop("cap1");
    }

    /// The retired set must survive a re-arm, or the truncation returns.
    ///
    /// The watchdog stops the tap and the next op spawns a FRESH engine thread.
    /// If the retired set went with the old thread, the client's next keepalive
    /// for a segment closed before the watchdog would re-open it — and
    /// `WavWriter::create` would truncate a wav that already holds audio, which
    /// is exactly the bug the set exists to prevent. This is reachable: the
    /// liveness close (client quiet) is followed by the watchdog 10 minutes
    /// later if the client stays quiet, and then by ops when it returns.
    #[test]
    fn a_re_armed_engine_still_refuses_segments_the_old_one_closed() {
        let dir = tempfile::tempdir().unwrap();
        let engine = AudioEngine::new();
        let path = dir.path().join("s0.wav");
        let closed: Arc<Mutex<Vec<(String, u64)>>> = Arc::default();
        let sink = {
            let closed = closed.clone();
            Arc::new(move |id: &str, b: u64| {
                closed.lock().unwrap().push((id.to_string(), b))
            })
        };

        engine
            .start_with_watchdog(
                "cap1",
                Box::new(EndlessSource { running: false }),
                sink,
                Duration::from_millis(50),
            )
            .unwrap();
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: path.clone()
                    }]
                )
                .applied
        );
        wait_for("s0 to record something", || {
            std::fs::metadata(&path)
                .map(|m| m.len() > WAV_HEADER_BYTES)
                .unwrap_or(false)
        });
        assert!(engine.apply_ops("cap1", 2, [EngineOp::End]).applied);
        // The close is asynchronous: read the size the ENGINE reported, not one
        // sampled while it was still writing.
        wait_for("s0 to close", || !closed.lock().unwrap().is_empty());
        let banked = closed.lock().unwrap()[0].1;
        let original_bytes = std::fs::read(&path).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().len(), banked);

        // The watchdog stops the tap; the next op re-arms with a new thread.
        wait_for("watchdog to fire", || !engine.status("cap1").0);
        // A batch delayed after its status check cannot reserve files
        // or consume the sequence while the recorder is shut down.
        let mut prepared = false;
        let late = engine
            .try_apply_ops("cap1", 3, || {
                prepared = true;
                Ok([EngineOp::End])
            })
            .unwrap();
        assert!(!prepared);
        assert!(!late.applied);
        assert!(!late.recording);
        assert_eq!(late.last_seq, None);
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();

        // A new profile starts at 1, learns the retained floor, and can
        // advance without resetting the engine or losing retired segments.
        let stale = engine.apply_ops("cap1", 1, []);
        assert!(!stale.applied);
        assert_eq!(stale.last_seq, Some(2));

        // A stale client re-asserts the segment the OLD thread closed.
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    3,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: path.clone()
                    }]
                )
                .applied
        );
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(
            std::fs::metadata(&path).unwrap().len(),
            banked,
            "the re-armed engine forgot s0 was closed and truncated it"
        );
        assert_eq!(
            engine.open_segment("cap1"),
            None,
            "the refused segment is not open"
        );
        let fresh_path = dir.path().join("fresh.wav");
        let recovered = engine.apply_ops(
            "cap1",
            4,
            [EngineOp::Begin {
                segment_id: "fresh".into(),
                path: fresh_path.clone(),
            }],
        );
        assert!(recovered.applied);
        assert_eq!(recovered.last_seq, Some(4));
        wait_for("new profile to record fresh audio", || {
            std::fs::metadata(&fresh_path)
                .map(|m| m.len() > WAV_HEADER_BYTES)
                .unwrap_or(false)
        });
        engine.stop("cap1");
        assert_eq!(
            std::fs::read(&path).unwrap(),
            original_bytes,
            "banked audio must be byte-identical"
        );
    }

    /// The engine publishes what it is actually recording.
    ///
    /// This is the client's only way to discover that the segment it keeps
    /// re-asserting was closed underneath it — without it, nothing is recorded
    /// again until the client's next pause or seek, which may be many minutes
    /// of watching away.
    #[test]
    fn the_open_segment_is_published_for_the_client() {
        let dir = tempfile::tempdir().unwrap();
        let engine = AudioEngine::new();
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert_eq!(
            engine.open_segment("cap1"),
            None,
            "nothing open before the first op"
        );

        let begin = |seq: u64, id: &str| {
            engine.apply_ops(
                "cap1",
                seq,
                [EngineOp::Begin {
                    segment_id: id.into(),
                    path: dir.path().join(format!("{id}.wav")),
                }],
            )
        };
        assert!(begin(1, "s0").applied);
        wait_for("s0 to be published", || {
            engine.open_segment("cap1").as_deref() == Some("s0")
        });

        // A new segment replaces it; an end clears it.
        assert!(begin(2, "s1").applied);
        wait_for("s1 to be published", || {
            engine.open_segment("cap1").as_deref() == Some("s1")
        });
        assert!(engine.apply_ops("cap1", 3, [EngineOp::End]).applied);
        wait_for("the end to clear it", || {
            engine.open_segment("cap1").is_none()
        });

        // Another capture's id never sees this one's state.
        assert_eq!(engine.open_segment("other"), None);
        engine.stop("cap1");
    }

    #[test]
    fn silent_capture_reconnects_and_requires_a_fresh_segment() {
        use std::sync::atomic::AtomicUsize;
        struct RecoveringSource {
            silent: Arc<AtomicBool>,
            recovered: Arc<AtomicUsize>,
        }
        impl CaptureSource for RecoveringSource {
            fn name(&self) -> &'static str {
                "recovering"
            }
            fn start(&mut self) -> Result<(), CaptureError> {
                Ok(())
            }
            fn stop(&mut self) {}
            fn recover(&mut self) -> Result<bool, CaptureError> {
                self.recovered.fetch_add(1, Ordering::SeqCst);
                Ok(true)
            }
            fn poll_chunk(&mut self) -> Option<AudioChunk> {
                Some(AudioChunk {
                    samples: vec![
                        if !self.silent.load(Ordering::SeqCst)
                            || self.recovered.load(Ordering::SeqCst) > 0
                        {
                            0.25
                        } else {
                            0.0
                        };
                        1600
                    ],
                    sample_rate_hz: 1600,
                    source_app: None,
                    captured_at_ms: 0,
                })
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let recovered = Arc::new(AtomicUsize::new(0));
        let silent = Arc::new(AtomicBool::new(false));
        let engine = AudioEngine::new();
        engine
            .start(
                "cap1",
                Box::new(RecoveringSource {
                    silent: silent.clone(),
                    recovered: recovered.clone(),
                }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        let begin = |id: &str| EngineOp::Begin {
            segment_id: id.into(),
            path: dir.path().join(format!("{id}.wav")),
        };
        engine.apply_ops("cap1", 1, [begin("s0")]);
        wait_for("initial audio", || {
            std::fs::metadata(dir.path().join("s0.wav"))
                .is_ok_and(|m| m.len() > 1000)
        });
        silent.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_secs(2);
        while recovered.load(Ordering::SeqCst) == 0 && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        if recovered.load(Ordering::SeqCst) == 0 {
            engine.stop("cap1");
            panic!("sustained silence should rebuild the source");
        }
        wait_for("closed old segment", || {
            engine.open_segment("cap1").is_none()
        });
        let before = std::fs::read(dir.path().join("s0.wav")).unwrap();
        engine.apply_ops("cap1", 2, [begin("s0")]);
        std::thread::sleep(Duration::from_millis(30));
        assert!(
            engine.open_segment("cap1").is_none(),
            "late keepalive must not overwrite audio"
        );
        engine.apply_ops("cap1", 3, [begin("s1")]);
        wait_for("recovered audio", || {
            std::fs::metadata(dir.path().join("s1.wav"))
                .is_ok_and(|m| m.len() > 1000)
        });
        engine.stop("cap1");
        assert_eq!(std::fs::read(dir.path().join("s0.wav")).unwrap(), before);
        let wav = std::fs::read(dir.path().join("s1.wav")).unwrap();
        assert!(wav[44..]
            .chunks_exact(2)
            .any(|b| i16::from_le_bytes([b[0], b[1]]) > 100));
        assert_eq!(recovered.load(Ordering::SeqCst), 1);
    }

    /// A capture that records SILENCE tells somebody too.
    ///
    /// A tap without the system-audio permission does not error — it delivers
    /// perfectly-formed chunks of zeros. Writes succeed, the manifest records
    /// real durations, coverage is claimed in full, and the extension shows
    /// "recording". An episode of "La casa de las flores" was watched and lost
    /// that way; the first sign of trouble was a dialog about SUBTITLES, after
    /// the fact.
    #[test]
    fn a_capture_that_records_only_silence_raises_a_fault() {
        let dir = tempfile::tempdir().unwrap();
        let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
        let engine = AudioEngine::new();
        {
            let faults = faults.clone();
            engine.set_fault_sink(Arc::new(move |f| {
                faults.lock().unwrap().push(f)
            }));
        }
        engine
            .start(
                "cap1",
                Box::new(SilentSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: dir.path().join("s0.wav")
                    }],
                )
                .applied
        );

        wait_for("the silent-capture fault", || {
            !faults.lock().unwrap().is_empty()
        });
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(faults.lock().unwrap().len(), 1, "one dead tap, one alert");
        let f = faults.lock().unwrap()[0].clone();
        assert!(
            f.detail.contains("no audio is reaching it"),
            "must say the recorder is getting nothing: {f:?}"
        );
        assert!(
            f.detail.contains("Screen & System Audio Recording"),
            "must name the actual remedy, not just the symptom: {f:?}"
        );
        engine.stop("cap1");
    }

    /// Real audio must never raise it — a working capture stays silent.
    #[test]
    fn a_capture_with_audio_raises_no_silence_fault() {
        let dir = tempfile::tempdir().unwrap();
        let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
        let engine = AudioEngine::new();
        {
            let faults = faults.clone();
            engine.set_fault_sink(Arc::new(move |f| {
                faults.lock().unwrap().push(f)
            }));
        }
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: dir.path().join("s0.wav")
                    }],
                )
                .applied
        );

        std::thread::sleep(Duration::from_millis(300));
        assert!(
            faults.lock().unwrap().is_empty(),
            "audible capture must not warn"
        );
        engine.stop("cap1");
    }

    /// A capture that cannot write TELLS somebody.
    ///
    /// The founder's disk filled during a recording. The extension went on
    /// showing "recording", the tap went on running, and every sample was
    /// discarded — the only trace was one stderr line per audio chunk, in a
    /// terminal nobody was watching. The episode was gone before anyone knew.
    #[test]
    fn a_capture_that_cannot_write_raises_a_fault() {
        let dir = tempfile::tempdir().unwrap();
        let faults: Arc<Mutex<Vec<crate::CaptureFault>>> = Arc::default();
        let engine = AudioEngine::new();
        {
            let faults = faults.clone();
            engine.set_fault_sink(Arc::new(move |f| {
                faults.lock().unwrap().push(f)
            }));
        }
        engine
            .start(
                "cap1",
                Box::new(EndlessSource { running: false }),
                Arc::new(|_, _| {}),
            )
            .unwrap();

        // A path that cannot be created: its parent is a FILE, not a directory.
        // Stands in for the full disk — same shape, and reproducible.
        let blocker = dir.path().join("not-a-dir");
        std::fs::write(&blocker, b"x").unwrap();
        assert!(
            engine
                .apply_ops(
                    "cap1",
                    1,
                    [EngineOp::Begin {
                        segment_id: "s0".into(),
                        path: blocker.join("s0.wav")
                    }],
                )
                .applied
        );

        wait_for("the fault to be raised", || {
            !faults.lock().unwrap().is_empty()
        });
        std::thread::sleep(Duration::from_millis(120));
        // ONCE. The tap delivers continuously and the drain reads 64 chunks a
        // pass, so a per-chunk retry would raise this dozens of times a second
        // — and the sink is a modal dialog.
        assert_eq!(faults.lock().unwrap().len(), 1, "one failure, one alert");
        let f = faults.lock().unwrap()[0].clone();
        assert!(
            f.title.contains("can't record"),
            "title is for a person: {f:?}"
        );
        assert!(
            f.detail.contains("not being saved") || f.detail.contains("is not"),
            "the detail must say what it COST, not just what errored: {f:?}"
        );
        assert!(
            f.detail.contains("start the recording again"),
            "and what to do about it: {f:?}"
        );
        engine.stop("cap1");
    }

    /// The disk-full case says so, in words a person can act on.
    #[test]
    fn a_full_disk_is_named_as_a_full_disk() {
        // THIS platform's disk-full code: ENOSPC on unix, ERROR_DISK_FULL on
        // Windows. Hardcoding 28 asserted the unix answer on both and so failed
        // on Windows, where 28 is not "no space" at all — which would have made
        // a genuinely full disk during capture report the generic remedy.
        let full_code = if cfg!(windows) { 112 } else { 28 };
        let full = std::io::Error::from_raw_os_error(full_code);
        assert!(
            remedy_for(&full).contains("disk is full"),
            "{}",
            remedy_for(&full)
        );

        // The OTHER platform's code must NOT be treated as a full disk here —
        // that is the half of the cfg the single-code version could not check.
        let other = std::io::Error::from_raw_os_error(if cfg!(windows) {
            28
        } else {
            112
        });
        assert!(
            remedy_for(&other).contains("library folder"),
            "{}",
            remedy_for(&other)
        );

        // Anything else gets the generic remedy rather than a wrong diagnosis.
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(
            remedy_for(&denied).contains("library folder"),
            "{}",
            remedy_for(&denied)
        );
    }

    /// The compatibility contract with the stitcher: a WavWriter file must be
    /// measurable by the exact ffmpeg decode `finish_session` uses.
    #[test]
    fn wav_writer_output_is_measurable_by_the_stitch_pipeline() {
        let available = crate::proc::tool("ffmpeg")
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !available {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seg.wav");
        let mut writer = WavWriter::create(&path, 16_000).unwrap();
        // 2 s of a quiet ramp.
        let samples: Vec<f32> =
            (0..32_000).map(|i| (i % 100) as f32 / 1000.0).collect();
        writer.append(&samples).unwrap();
        writer.finalize().unwrap();

        let ms = crate::capture::measure_audio_ms(&path)
            .expect("ffmpeg must decode our wav");
        assert!((1900..=2100).contains(&ms), "expected ~2000ms, got {ms}");
    }

    #[test]
    fn wire_ops_deserialize_the_extension_shape() {
        let json = concat!(
            r#"["#,
            "\n",
            r#"            "#,
            r#"{"op":"segment-start","segment":{"segmentId":"s0","mediaTimeM"#,
            r#"s":1234,"rate":1.5}},"#,
            "\n",
            r#"            {"op":"segment-end"}"#,
            "\n",
            r#"        ]"#,
        );
        let ops: Vec<WireSegmentOp> = serde_json::from_str(json).unwrap();
        match &ops[0] {
            WireSegmentOp::Start { segment } => {
                assert_eq!(segment.segment_id, "s0");
                assert_eq!(segment.media_time_ms, 1234);
                assert_eq!(segment.rate, 1.5);
            }
            other => panic!("expected start, got {other:?}"),
        }
        assert!(matches!(ops[1], WireSegmentOp::End));
    }
}
