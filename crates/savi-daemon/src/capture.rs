//! M2 capture sessions: the extension → daemon ingest pipeline.
//!
//! The browser extension records tab audio in MEDIA-TIME-KEYED segments
//! (a new segment on every pause/seek/rate-change; chunks within a segment
//! are contiguous MediaRecorder blobs). The daemon reassembles the episode
//! timeline by placing each segment at its media-time offset — wall-clock
//! never enters the math, so pauses and replays can't desync audio from
//! subtitle timestamps (design doc, Milestone 2).
//!
//! Contract (all under the bearer token, like every /api route):
//!   POST /v2/capture/start    {episodeId, show?, title?, lang?} → {captureId}
//!     captureId = safe(episodeId), deterministic — resend the same
//!     episodeId to RESUME (append to the existing session). episodeId may
//!     contain ':' (e.g. "netflix:81932329") and is NOT run through valid_id.
//!     show/title set the output path <show>/<episode>.m4a.
//!   POST /v2/capture/chunk?captureId=&segmentId=&mediaTimeMs=&rate=
//!        raw body bytes (audio/webm from MediaRecorder; any
//!        ffmpeg-readable container works) — mediaTimeMs/rate are read
//!        from the FIRST chunk of a segment, ignored on appends
//!   POST /v2/capture/subtitles {captureId, content, format: "srt"|"vtt"}
//!   POST /v2/capture/finish   {captureId} → stitch → condense → episode
//!
//! Rate handling: a segment recorded at rate R plays R× faster than media
//! time; atempo=1/R stretches it back. ffmpeg's atempo supports 0.5–2.0 —
//! rates outside [0.5, 2.0] mark the segment timeline-suspect (rejected
//! with a clear error; Whisper-fallback alignment is a later concern).

mod finish;
mod identity;
mod live_clip;
mod manager_audio;
mod manager_lifecycle;
mod manifest;
mod stitch;

pub(crate) use finish::{
    complete_finish, finish_session_serialized, record_finish_failure,
};
pub use finish::{
    finish_failure_message, finish_session, suspicious_condense, FinishOutput,
    FINISH_FAILED_MARKER,
};
use finish::{manifest_finish_failed, write_finish_failure};
pub use identity::{client_segment_id, safe, sanitize, segment_key};
pub use live_clip::{
    clip_line_from_live_capture, clip_line_from_live_capture_at,
};
use manifest::{authorize_writer, write_manifest, Manifest};
pub use stitch::{
    measure_audio_ms, plan_stitch, stitch_to_wav, StitchStep, TimedSegment,
};
pub(crate) use stitch::{merge_ranges, subtract_interval};
use stitch::{parse_hhmmss_ms, parse_last_time_ms};

use std::collections::HashMap;

use std::io::Write;

use std::path::{Path, PathBuf};

use std::sync::{Arc, Mutex, OnceLock, Weak};

/// One recorded segment: contiguous audio starting at a media-time offset.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentMeta {
    pub segment_id: String,
    pub media_time_ms: i64,
    pub rate: f32,
    pub path: PathBuf,
    pub bytes: u64,
}

#[derive(Debug)]
pub struct CaptureSession {
    pub capture_id: String,
    pub(crate) sync_owner: Option<String>,
    pub episode_id: String,
    pub show: Option<String>,
    /// Stable platform show id ("netflix:80209013") for library grouping.
    pub show_id: Option<String>,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub dir: PathBuf,
    pub segments: Vec<SegmentMeta>,
    pub subtitles: Option<(String, String)>, // (content, format)
    /// What `capture/start` asked for: `Some(true)` = the daemon's own tap
    /// records this session, `Some(false)` = subtitles only, `None` = legacy
    /// (the extension posts its own webm chunks — the tap must NOT run).
    ///
    /// PERSISTED, because the `AudioEngine` lives only in memory. After a
    /// daemon restart the session comes back from disk but the engine has no
    /// record of it, and without this the routes cannot tell a session that
    /// never wanted audio from one whose recorder died with the old process —
    /// so they assumed the former and never re-armed the tap.
    pub audio: Option<bool>,
    /// Browser-family hint from `capture/start`, kept for the same reason: a
    /// re-arm has to rebuild the same narrowed tap.
    pub browser: Option<String>,
    /// How many times this session has been RESUMED — see [`segment_key`].
    ///
    /// The extension numbers segments from `s0` on every `capture/start`, but
    /// the captureId is deterministic, so re-entering an episode resumes this
    /// same session. Without a generation, session 2's `s0` is session 1's
    /// `s0`: same wav file (truncated away) and, worse, session 1's media
    /// time, so the new audio is filed under minutes that were already
    /// covered while the minutes actually watched land nowhere.
    pub segment_generation: u32,
    pub playback_generation: Option<String>,
}

#[derive(Clone, Copy)]
pub(crate) enum CaptureWriter<'a> {
    Verified(&'a str),
    Mismatched,
    Offline,
}

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("unknown capture session")]
    UnknownSession,
    #[error("capture belongs to another sync account")]
    WriterChanged,
    #[error("stale capture generation")]
    StaleGeneration,
    #[error("capture does not accept legacy audio chunks")]
    ChunkModeRequired,
    #[error("capture has no subtitles. POST /v2/capture/subtitles first")]
    NoSubtitles,
    #[error("capture has no audio segments")]
    NoSegments,
    /// The session DID record segments — `announced` of them — and not one
    /// survived to be stitched: every file was missing or unmeasurable. This is
    /// not `NoSegments` (audio was never on) and must not finish quietly as
    /// transcript-only the way that case correctly does: the user watched with
    /// recording on and got nothing, and nothing said so.
    /// `silent` is called out separately because it means something completely
    /// different from the other two: the segments were announced and their
    /// files reserved, and the TAP never delivered a sample into them. Nothing
    /// is wrong with the audio pipeline — there was no audio.
    #[error(
        "all {announced} recorded segments were lost \
         ({silent} empty: the tap captured nothing, {missing} missing, \
          {unreadable} unreadable)"
    )]
    AllSegmentsLost {
        announced: usize,
        missing: usize,
        unreadable: usize,
        silent: usize,
    },
    #[error("segment rate {0} outside atempo range 0.5-2.0: timeline-suspect")]
    RateOutOfRange(f32),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("ffmpeg failed ({status}): {stderr}")]
    Ffmpeg { status: i32, stderr: String },
    #[error("condense: {0}")]
    Condense(#[from] crate::condense::CondenseError),
    #[error("manifest: {0}")]
    Manifest(#[from] serde_json::Error),
    #[error("unknown take {0}")]
    UnknownTake(String),
    #[error("no takes are enabled. Enable at least one")]
    NoEnabledTakes,
}

pub(crate) enum FinishRequest {
    Client(Option<String>),
    Idle(std::time::Duration),
}

/// In-memory session registry. Daemon-scale (one user, a handful of
/// concurrent captures); sessions die with the process — the extension
/// restarts a capture if the daemon restarted mid-episode.
pub struct CaptureManager {
    // Lock order: sessions before activity whenever both guards are held.
    // Segment-close callbacks and persistence stamp activity under sessions;
    // taking activity first would deadlock the recorder against the idle sweep.
    sessions: Mutex<HashMap<String, CaptureSession>>,
    /// Last time anything touched each session (ops, chunks, subtitles,
    /// watched lines). In-memory only — the orphan sweeper reaps sessions
    /// whose extension went away without finishing (browser quit/crash), so
    /// an episode can't stay "capturing" (and unsyncable) forever.
    activity: Mutex<HashMap<String, std::time::Instant>>,
    root: PathBuf,
}

// Serialize client writes, recorder shutdown and directory cleanup for one
// capture. The recorder close callback only takes the session lock, so it
// can report the final WAV size while finish holds this lifecycle lock.
pub(crate) fn lifecycle_lock(capture_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> =
        OnceLock::new();
    let mut locks = LOCKS.get_or_init(Mutex::default).lock().unwrap();
    if let Some(lock) = locks.get(capture_id).and_then(Weak::upgrade) {
        return lock;
    }
    locks.retain(|_, lock| lock.strong_count() != 0);
    let lock = Arc::new(Mutex::new(()));
    locks.insert(capture_id.to_owned(), Arc::downgrade(&lock));
    lock
}

static MANAGER: OnceLock<Arc<CaptureManager>> = OnceLock::new();

impl CaptureManager {
    /// Global accessor; `root` is only used on first call (library/.capture).
    /// On that first init the manager **reloads any open sessions from disk**
    /// (`.capture/*/manifest.json`) so a daemon restart/crash/sleep doesn't
    /// orphan an in-flight capture.
    pub fn global(root: &Path) -> &'static CaptureManager {
        Self::shared(root)
    }

    pub(crate) fn shared(root: &Path) -> &'static Arc<Self> {
        MANAGER.get_or_init(|| {
            let manager = Self::new(root);
            if let Err(e) = manager.reload() {
                eprintln!("savi: capture session reload failed: {e}");
            }
            Arc::new(manager)
        })
    }

    pub(crate) fn new(root: &Path) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: root.join(".capture"),
        }
    }

    /// Record activity for a session (no-op for unknown ids). Routes call this
    /// on every op/chunk/subtitle batch — and on watched-line events, which
    /// flow steadily during real watching even for audio-less captures — so
    /// the orphan sweeper only ever reaps sessions nobody is feeding.
    pub fn touch(&self, capture_id: &str) {
        let sessions = self.sessions.lock().unwrap();
        if sessions.contains_key(capture_id) {
            self.stamp(capture_id);
        }
    }

    /// Stamp the activity clock without consulting the sessions map (safe to
    /// call while holding the sessions lock).
    fn stamp(&self, capture_id: &str) {
        self.activity
            .lock()
            .unwrap()
            .insert(capture_id.to_string(), std::time::Instant::now());
    }

    /// Test hook: age one session's activity stamp so a sweep with a REAL
    /// threshold reaps exactly it — the manager is process-global, so tests
    /// must never sweep with a zero threshold (they'd reap each other's
    /// live sessions).
    #[cfg(test)]
    pub(crate) fn backdate_activity(
        &self,
        capture_id: &str,
        by: std::time::Duration,
    ) {
        let then = std::time::Instant::now()
            .checked_sub(by)
            .unwrap_or_else(std::time::Instant::now);
        self.activity
            .lock()
            .unwrap()
            .insert(capture_id.to_string(), then);
    }

    /// Session ids idle for at least `idle_for` — candidates for the orphan
    /// sweep. A session with no recorded activity (shouldn't happen — start
    /// and reload both stamp) counts as idle.
    pub fn idle_ids(&self, idle_for: std::time::Duration) -> Vec<String> {
        // Session writers stamp activity while holding sessions. Use the same
        // order so a sweep cannot deadlock a segment close or subtitle save.
        let sessions = self.sessions.lock().unwrap();
        let activity = self.activity.lock().unwrap();
        sessions
            .keys()
            .filter(|id| {
                activity
                    .get(*id)
                    .map(|at| at.elapsed() >= idle_for)
                    .unwrap_or(true)
            })
            .cloned()
            .collect()
    }

    /// The manager's `.capture` root (fixed at first `global()` call —
    /// per-process, NOT per-config). Lets tests and diagnostics locate
    /// session working dirs without re-deriving the OnceLock's root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Whether a capture session is currently open for `capture_id`. Guards
    /// destructive episode operations (audio-sync delete) against racing an
    /// in-flight capture.
    pub fn is_active(&self, capture_id: &str) -> bool {
        self.sessions.lock().unwrap().contains_key(capture_id)
    }

    /// Keep session registration and FINISH claims out of a short mutation.
    pub(crate) fn while_inactive<T>(
        &self,
        capture_id: &str,
        operation: impl FnOnce() -> T,
    ) -> Option<T> {
        let sessions = self.sessions.lock().unwrap();
        if sessions.contains_key(capture_id) {
            return None;
        }
        let result = operation();
        drop(sessions);
        Some(result)
    }

    /// Every open session, as `(capture_id, episode_id)`.
    ///
    /// The daemon can END a capture on its own — the orphan sweeper reaps
    /// sessions nobody is feeding — and until now nothing could ask it what
    /// was still open. The extension therefore kept its own record as the only
    /// answer, which went stale the moment a sweep fired: it would refuse to
    /// start a new capture ("a savi capture is already running") for a session
    /// the daemon had already finished, with no way out but closing the tab.
    pub fn active_sessions(&self) -> Vec<(String, String)> {
        let sessions = self.sessions.lock().unwrap();
        let mut open: Vec<(String, String)> = sessions
            .values()
            .map(|s| (s.capture_id.clone(), s.episode_id.clone()))
            .collect();
        // Stable order so the response doesn't reshuffle between polls purely
        // because of HashMap iteration order.
        open.sort();
        open
    }
}

#[cfg(test)]
mod tests;
