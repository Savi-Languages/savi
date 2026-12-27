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

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

/// Filesystem-safe, **deterministic** key for an episode id. The SAME
/// `episode_id` always maps to the SAME key (and thus the same working dir),
/// which is what makes resume work: `capture/start` for an episode whose dir
/// already exists reopens it. Path-unsafe characters (`/`, `\`, `:`, control
/// chars, and a handful of shell/Windows-reserved glyphs) collapse to a
/// single `_`; the result is never empty and never `.`/`..`.
///
/// This is the working-dir name (one path component) — it intentionally
/// strips ALL slashes, unlike [`sanitize`] (which keeps spaces/unicode for
/// human-facing show/episode folder names but is still single-level).
pub fn safe(episode_id: &str) -> String {
    let mut out = String::with_capacity(episode_id.len());
    let mut last_underscore = false;
    for ch in episode_id.chars() {
        // Allow ASCII alphanumerics, `.`, `-`, and `_`; replace everything
        // else (path separators, `:`, control chars, unicode, spaces) with a
        // single `_`. Keeping `.` here is fine — we reject the pure "." / ".."
        // results below — and it preserves readability of ids like
        // "host:slug.v2".
        let keep =
            ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_';
        if keep {
            out.push(ch);
            last_underscore = false;
        } else if !last_underscore {
            out.push('_');
            last_underscore = true;
        }
    }
    // A leading dot would let "." / ".." (or ".foo" hidden dirs) slip through;
    // collapse a fully-dotted or empty result to a stable placeholder.
    if out.is_empty() || out.chars().all(|c| c == '.') {
        return "_".to_string();
    }
    out
}

/// Sanitize a human-facing label (show or episode title) into a single-level
/// filesystem name. Unlike [`safe`], this KEEPS spaces and unicode (Japanese
/// titles must survive) — it only strips/replaces what the filesystem or the
/// one-level library layout can't tolerate: path separators (`/`, `\`), the
/// Windows-hostile `:`, a leading dot (would hide the file / create `..`),
/// and any control characters. Trailing whitespace/dots are trimmed. An empty
/// result returns `None` so callers can fall back (`Unknown Show` / captureId).
pub fn sanitize(label: &str) -> Option<String> {
    let replaced: String = label
        .chars()
        .map(|ch| {
            if ch == '/' || ch == '\\' || ch == ':' || ch.is_control() {
                ' '
            } else {
                ch
            }
        })
        .collect();
    // Trim surrounding whitespace and leading dots (so ".." / ".hidden" can't
    // appear as a component). Trailing dots/spaces are stripped too (Windows
    // forbids them on a name's tail).
    let trimmed = replaced
        .trim()
        .trim_start_matches('.')
        .trim_matches(|c: char| c.is_whitespace())
        .trim_end_matches('.')
        .trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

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

/// The manifest key for a client-supplied `segment_id` in a given generation.
///
/// Generation 0 is verbatim, so a fresh capture (and every manifest written
/// before generations existed) is unchanged on disk.
pub fn segment_key(generation: u32, segment_id: &str) -> String {
    if generation == 0 {
        segment_id.to_string()
    } else {
        format!("g{generation}-{segment_id}")
    }
}

/// Inverse of [`segment_key`] — the id the CLIENT knows this segment by.
///
/// Required, not cosmetic: `playback-state` reports the open segment back, and
/// the client compares it against its own id. Answer `g2-s0` to a client that
/// said `s0` and it sees a permanent mismatch, re-anchors, gets another
/// mismatch, and shreds the capture into fragments.
pub fn client_segment_id(generation: u32, key: &str) -> String {
    if generation == 0 {
        return key.to_string();
    }
    key.strip_prefix(&format!("g{generation}-"))
        .unwrap_or(key)
        .to_string()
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

/// Bounded user-facing explanation. Raw tool output belongs in the failure
/// marker and daemon log, never in a native dialog or browser error toast.
pub fn finish_failure_message(error: &CaptureError) -> String {
    let reason = match error {
        CaptureError::Ffmpeg { .. }
        | CaptureError::Condense(crate::condense::CondenseError::Ffmpeg {
            ..
        }) => "Savi couldn't combine the recorded audio.",
        CaptureError::Condense(
            crate::condense::CondenseError::NoAudibleAudio,
        ) => {
            "No audible audio was captured. Check recording permission and \
             that \
                 the browser isn't muted."
        }
        CaptureError::Io(_) => {
            "Savi couldn't write the recording. Check free \
             disk space and library access."
        }
        CaptureError::NoSubtitles => "The recording is missing its subtitles.",
        _ => "Savi couldn't finish processing this recording.",
    };
    format!(
        "{reason} The recording files have been kept, but this recording \
         isn't in your library yet. Reopen the episode and record again to \
         retry. Technical details: finish-failed.txt in the recording folder, \
         or the Savi daemon log."
    )
}

// ── On-disk manifest (persistence + restart recovery) ───────────────────────

/// One segment as stored in `manifest.json`. The audio bytes live in `file`
/// (a bare filename, relative to the working dir — the dir can be relocated
/// without rewriting the manifest); the absolute path is reconstructed on
/// load.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSegment {
    segment_id: String,
    media_time_ms: i64,
    rate: f32,
    bytes: u64,
    file: String,
}

/// `(content, format)` subtitles, as stored in the manifest.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSubtitles {
    content: String,
    format: String,
}

/// The complete on-disk session state. Written on start, on every
/// `append_chunk`, and on `set_subtitles`, so a daemon restart can rebuild
/// the in-memory session from disk (the `.webm` bytes were never lost — only
/// this segment→media-time/rate map was, before v2).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    #[serde(default)]
    sync_owner: Option<String>,
    episode_id: String,
    capture_id: String,
    show: Option<String>,
    #[serde(default)]
    show_id: Option<String>,
    title: Option<String>,
    lang: Option<String>,
    subtitles: Option<ManifestSubtitles>,
    segments: Vec<ManifestSegment>,
    /// Audio intent + browser hint from `capture/start` — see
    /// [`CaptureSession::audio`]. `#[serde(default)]` so a manifest written by
    /// an older daemon still loads (as legacy/no-hint).
    #[serde(default)]
    audio: Option<bool>,
    #[serde(default)]
    browser: Option<String>,
    /// Resume counter — see [`CaptureSession::segment_generation`]. Defaults to
    /// 0 so a manifest written before generations existed keeps its verbatim
    /// segment ids.
    #[serde(default)]
    segment_generation: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    playback_generation: Option<String>,
}

impl Manifest {
    const FILE: &'static str = "manifest.json";

    /// Snapshot a live session into its serializable manifest form.
    fn from_session(session: &CaptureSession) -> Self {
        Manifest {
            sync_owner: session.sync_owner.clone(),
            episode_id: session.episode_id.clone(),
            capture_id: session.capture_id.clone(),
            show: session.show.clone(),
            show_id: session.show_id.clone(),
            title: session.title.clone(),
            lang: session.lang.clone(),
            audio: session.audio,
            browser: session.browser.clone(),
            segment_generation: session.segment_generation,
            playback_generation: session.playback_generation.clone(),
            subtitles: session.subtitles.as_ref().map(|(content, format)| {
                ManifestSubtitles {
                    content: content.clone(),
                    format: format.clone(),
                }
            }),
            segments: session
                .segments
                .iter()
                .map(|s| ManifestSegment {
                    segment_id: s.segment_id.clone(),
                    media_time_ms: s.media_time_ms,
                    rate: s.rate,
                    bytes: s.bytes,
                    // File name only — the dir is implied by where the
                    // manifest lives, so the working dir stays relocatable.
                    file: s
                        .path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| format!("{}.webm", s.segment_id)),
                })
                .collect(),
        }
    }

    /// Rebuild a live session from a manifest found under `dir`, restoring
    /// absolute segment paths (`dir.join(file)`).
    fn into_session(self, dir: PathBuf) -> CaptureSession {
        let segments = self
            .segments
            .into_iter()
            .map(|s| SegmentMeta {
                path: dir.join(&s.file),
                segment_id: s.segment_id,
                media_time_ms: s.media_time_ms,
                rate: s.rate,
                bytes: s.bytes,
            })
            .collect();
        CaptureSession {
            capture_id: self.capture_id,
            sync_owner: self.sync_owner,
            episode_id: self.episode_id,
            show: self.show,
            show_id: self.show_id,
            title: self.title,
            lang: self.lang,
            dir,
            segments,
            subtitles: self.subtitles.map(|s| (s.content, s.format)),
            audio: self.audio,
            browser: self.browser,
            segment_generation: self.segment_generation,
            playback_generation: self.playback_generation,
        }
    }
}

/// Persist a session's manifest atomically (write to a temp sibling, then
/// rename) so a concurrent reader/crash never sees a half-written file. The
/// manager holds its `Mutex` across this call, so writers don't race each
/// other; the temp+rename guards readers (and `reload` on a fresh process).
fn write_manifest(session: &CaptureSession) -> Result<(), CaptureError> {
    let manifest = Manifest::from_session(session);
    let json = serde_json::to_string_pretty(&manifest)?;
    let final_path = session.dir.join(Manifest::FILE);
    let tmp_path = session.dir.join(format!("{}.tmp", Manifest::FILE));
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(&tmp_path, &final_path)?;
    Ok(())
}

fn authorize_writer(
    session: &mut CaptureSession,
    writer: CaptureWriter<'_>,
) -> Result<(), CaptureError> {
    let Some(owner) = session.sync_owner.as_deref() else {
        return Ok(());
    };
    match writer {
        CaptureWriter::Verified(actual) if actual == owner => Ok(()),
        CaptureWriter::Verified(_) | CaptureWriter::Mismatched => {
            Err(CaptureError::WriterChanged)
        }
        CaptureWriter::Offline => {
            // Persist the loss of provenance before accepting any local data.
            let previous = session.sync_owner.take();
            if let Err(error) = write_manifest(session) {
                session.sync_owner = previous;
                return Err(error);
            }
            Ok(())
        }
    }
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

    /// Scan `<root>/.capture/*/manifest.json` and load each into the
    /// in-memory session map, rebuilding `SegmentMeta` from the manifest (the
    /// `.webm` files are already on disk). Idempotent — re-keys by captureId,
    /// so calling it twice just overwrites with the same data. A working dir
    /// without a readable/parseable manifest is skipped, not fatal.
    ///
    /// A manifest matching a [`FINISH_FAILED_MARKER`] is skipped: its session
    /// already ran to a finish that FAILED, and reloading it would retry that
    /// same doomed finish 90 idle minutes after every daemon start, forever —
    /// one dead placeholder session produced six identical silent takes and six
    /// "couldn't save this episode" dialogs over four days that way. The files
    /// stay on disk, and a re-watch resumes them (`start` clears the marker).
    pub fn reload(&self) -> Result<(), CaptureError> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(e) => e,
            // No `.capture` dir yet → nothing to recover.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let mut sessions = self.sessions.lock().unwrap();
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let manifest_path = dir.join(Manifest::FILE);
            let raw = match std::fs::read_to_string(&manifest_path) {
                Ok(raw) => raw,
                Err(_) => continue, // no manifest in this dir — skip
            };
            match serde_json::from_str::<Manifest>(&raw) {
                Ok(manifest) => {
                    if manifest_finish_failed(&dir, manifest.segment_generation)
                    {
                        continue;
                    }
                    let session = manifest.into_session(dir);
                    // Fresh activity stamp: a recovered session gets a full
                    // idle window before the orphan sweeper may reap it.
                    self.stamp(&session.capture_id);
                    sessions.insert(session.capture_id.clone(), session);
                }
                Err(e) => eprintln!(
                    "savi: ignoring corrupt manifest {}: {e}",
                    manifest_path.display()
                ),
            }
        }
        Ok(())
    }

    /// Start (or **resume**) a capture for `episode_id`. The capture id is
    /// `safe(episode_id)` — deterministic, so the same episode always maps to
    /// the same working dir. If a session for that id is already in memory OR
    /// a `manifest.json` exists on disk, it is RESUMED (loaded, kept for
    /// appending) instead of recreated; new segments append (fresh
    /// segmentIds) and overlaps resolve via first-listen-wins at finish.
    /// Returns the (stable) capture id.
    #[cfg(test)]
    pub fn start(
        &self,
        episode_id: String,
        show: Option<String>,
        show_id: Option<String>,
        title: Option<String>,
        lang: Option<String>,
        audio: Option<bool>,
        browser: Option<String>,
    ) -> Result<String, CaptureError> {
        self.start_scoped(
            episode_id, show, show_id, title, lang, audio, browser, None, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_scoped(
        &self,
        episode_id: String,
        show: Option<String>,
        show_id: Option<String>,
        title: Option<String>,
        lang: Option<String>,
        audio: Option<bool>,
        browser: Option<String>,
        sync_owner: Option<String>,
        playback_generation: Option<String>,
    ) -> Result<String, CaptureError> {
        let capture_id = safe(&episode_id);
        self.stamp(&capture_id);
        let dir = self.root.join(&capture_id);

        // Guarantee the working dir exists up front, on EVERY path. A resumed
        // session (in memory or on disk) can outlive its directory if a prior
        // finish deleted it — then the next manifest/chunk write fails with
        // ENOENT ("No such file or directory"). create_dir_all is a no-op when
        // the dir is already present, so true resumes are unaffected.
        std::fs::create_dir_all(&dir)?;

        let mut sessions = self.sessions.lock().unwrap();

        // Already live in memory → resume as-is (keep its segments/subtitles),
        // but re-record the audio intent: the user may have toggled audio
        // recording between the two starts, and a stale intent would either
        // strand the tap or arm it against the user's setting.
        if let Some(session) = sessions.get_mut(&capture_id) {
            let previous_owner = session.sync_owner.clone();
            if session.sync_owner != sync_owner {
                session.sync_owner = None;
            }
            let previous_audio = std::mem::replace(&mut session.audio, audio);
            let previous_browser =
                std::mem::replace(&mut session.browser, browser);
            let previous_generation = std::mem::replace(
                &mut session.playback_generation,
                playback_generation,
            );
            // A new `start` means a new segmenter on the client, numbering from
            // s0 again. Bump the generation so those ids cannot land on the
            // previous run's segments.
            session.segment_generation += 1;
            if let Err(error) = write_manifest(session) {
                session.sync_owner = previous_owner;
                session.audio = previous_audio;
                session.browser = previous_browser;
                session.playback_generation = previous_generation;
                session.segment_generation -= 1;
                return Err(error);
            }
            let _ = std::fs::remove_file(dir.join(FINISH_FAILED_MARKER));
            return Ok(capture_id);
        }

        // On disk from a previous process → reload and resume.
        let manifest_path = dir.join(Manifest::FILE);
        if manifest_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&manifest_path) {
                if let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) {
                    let mut session = manifest.into_session(dir);
                    if session.sync_owner != sync_owner {
                        session.sync_owner = None;
                    }
                    session.audio = audio;
                    session.browser = browser;
                    session.playback_generation = playback_generation;
                    session.segment_generation += 1; // see the in-memory branch
                    write_manifest(&session)?;
                    let _ = std::fs::remove_file(
                        session.dir.join(FINISH_FAILED_MARKER),
                    );
                    sessions.insert(capture_id.clone(), session);
                    return Ok(capture_id);
                }
            }
            // Manifest unreadable/corrupt → fall through and start fresh
            // (overwriting the bad manifest), so a poisoned file can't wedge
            // an episode forever.
        }

        let session = CaptureSession {
            capture_id: capture_id.clone(),
            sync_owner,
            episode_id,
            show,
            show_id,
            title,
            lang,
            dir,
            segments: Vec::new(),
            subtitles: None,
            audio,
            browser,
            segment_generation: 0,
            playback_generation,
        };
        write_manifest(&session)?;
        let _ = std::fs::remove_file(session.dir.join(FINISH_FAILED_MARKER));
        sessions.insert(capture_id.clone(), session);
        Ok(capture_id)
    }

    /// `Some(browser_hint)` when this session's audio SHOULD be recorded by the
    /// daemon's own tap — i.e. `capture/start` was called with `audio: true`.
    /// `None` for subtitles-only, legacy chunk-mode, and unknown sessions.
    ///
    /// This is what lets a route re-arm a recorder it has no memory of. The
    /// engine's own `dormant_hint` can only answer for a capture it already
    /// tracks, so after a daemon restart it says "nothing to re-arm" about a
    /// session that very much wants recording.
    pub fn audio_hint(&self, capture_id: &str) -> Option<Option<String>> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(capture_id)?;
        (session.audio == Some(true)).then(|| session.browser.clone())
    }

    /// Check the generation before touching the session or accessing the tap.
    /// The caller holds the capture's lifecycle lock across this check and
    /// playback admission so a same-ID start cannot replace the generation.
    pub(crate) fn accepts_playback_generation(
        &self,
        capture_id: &str,
        generation: Option<&str>,
    ) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .get(capture_id)
            .is_some_and(|session| {
                session.playback_generation.as_deref() == generation
            })
    }

    /// This session's resume counter, for [`segment_key`] /
    /// [`client_segment_id`]. `0` for an unknown session, which is also the
    /// identity transform — an unknown id is about to 404 anyway.
    pub fn segment_generation(&self, capture_id: &str) -> u32 {
        self.sessions
            .lock()
            .unwrap()
            .get(capture_id)
            .map_or(0, |s| s.segment_generation)
    }

    /// First chunk of a segment creates it (recording mediaTimeMs + rate);
    /// later chunks with the same segment_id append bytes. The manifest is
    /// rewritten after every chunk so a restart recovers the exact byte/rate
    /// state.
    #[cfg(test)]
    pub fn append_chunk(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
        bytes: &[u8],
    ) -> Result<u64, CaptureError> {
        self.append_chunk_from(
            capture_id,
            segment_id,
            media_time_ms,
            rate,
            bytes,
            CaptureWriter::Offline,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn append_chunk_from(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
        bytes: &[u8],
        writer: CaptureWriter<'_>,
    ) -> Result<u64, CaptureError> {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;

        if session.audio.is_some() || session.playback_generation.is_some() {
            return Err(CaptureError::ChunkModeRequired);
        }
        authorize_writer(session, writer)?;

        // Namespaced like `begin_local_segment`: a resumed session's `s0` must
        // not append into the previous run's file.
        let key = segment_key(session.segment_generation, segment_id);
        let existing =
            session.segments.iter_mut().find(|s| s.segment_id == key);
        let path = match existing {
            Some(meta) => {
                if meta.path.extension().and_then(|ext| ext.to_str())
                    != Some("webm")
                {
                    return Err(CaptureError::ChunkModeRequired);
                }
                meta.bytes += bytes.len() as u64;
                meta.path.clone()
            }
            None => {
                let path = session.dir.join(format!("{key}.webm"));
                session.segments.push(SegmentMeta {
                    segment_id: key.clone(),
                    media_time_ms,
                    rate,
                    path: path.clone(),
                    bytes: bytes.len() as u64,
                });
                path
            }
        };
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        file.write_all(bytes)?;
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(bytes.len() as u64)
    }

    /// The engine admits the sequence before calling this. Stage every
    /// new entry under one session lock, then publish a single manifest.
    /// On failure discard the staged suffix. Empty placeholders are safe
    /// to reuse; never unlink a file that might contain banked audio.
    pub fn prepare_playback(
        &self,
        capture_id: &str,
        ops: &[crate::capture_audio::WireSegmentOp],
    ) -> Result<Vec<crate::capture_audio::EngineOp>, CaptureError> {
        use crate::capture_audio::{EngineOp, WireSegmentOp};

        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        let original = session.segments.len();
        let result = (|| {
            let mut commands = Vec::with_capacity(ops.len());
            for op in ops {
                match op {
                    WireSegmentOp::Start { segment } => {
                        let (key, path) = Self::register_segment(
                            session,
                            &segment.segment_id,
                            segment.media_time_ms,
                            segment.rate,
                        )?;
                        if crate::verbose_logging() {
                            eprintln!(
                                "savi: capture {capture_id} opening segment \
                                 {key} at {}ms",
                                segment.media_time_ms
                            );
                        }
                        commands.push(EngineOp::Begin {
                            segment_id: key,
                            path,
                        });
                    }
                    WireSegmentOp::End => commands.push(EngineOp::End),
                }
            }
            if session.segments.len() != original {
                write_manifest(session)?;
            }
            Ok(commands)
        })();
        if result.is_err() {
            session.segments.truncate(original);
        }
        result
    }

    #[cfg(test)]
    fn begin_local_segment(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
    ) -> Result<(String, PathBuf), CaptureError> {
        use crate::capture_audio::{EngineOp, WireSegmentMeta, WireSegmentOp};
        let segment = WireSegmentMeta {
            segment_id: segment_id.into(),
            media_time_ms,
            rate,
        };
        let mut ops = self.prepare_playback(
            capture_id,
            &[WireSegmentOp::Start { segment }],
        )?;
        match ops.pop() {
            Some(EngineOp::Begin { segment_id, path }) => {
                Ok((segment_id, path))
            }
            _ => unreachable!("one start yields one begin"),
        }
    }

    /// Register a daemon-recorded segment (SV-18): the counterpart of
    /// `append_chunk`'s first-chunk branch for segments whose audio the
    /// daemon's own tap writes (wav, via the capture-audio engine) instead of
    /// arriving as extension-recorded webm chunks. Returns the segment's file
    /// path; idempotent on `segment_id`. Wav and webm segments coexist in one
    /// session — the manifest stores bare filenames and the stitcher measures
    /// files with ffmpeg, format-agnostically.
    /// `segment_id` is the CLIENT's id; the returned key is what the manifest
    /// and the engine use. Namespacing happens HERE rather than at the call
    /// site, so a caller cannot forget it and silently reopen the previous
    /// run's segment.
    fn register_segment(
        session: &mut CaptureSession,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
    ) -> Result<(String, PathBuf), CaptureError> {
        let key = segment_key(session.segment_generation, segment_id);
        if let Some(meta) =
            session.segments.iter().find(|s| s.segment_id == key)
        {
            return Ok((key, meta.path.clone()));
        }
        let path = session.dir.join(format!("{key}.wav"));
        // Publish a real path even if the tap has not delivered samples yet.
        // The recorder initializes this empty file on its first audio chunk.
        // Both registration and the recorder preserve any audio already there.
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    && path.is_file() => {}
            Err(e) => return Err(CaptureError::Io(e)),
        }
        session.segments.push(SegmentMeta {
            segment_id: key.clone(),
            media_time_ms,
            rate,
            path: path.clone(),
            bytes: 0,
        });
        Ok((key, path))
    }

    /// The id the CLIENT knows a manifest key by, for this session.
    pub fn client_segment_id(&self, capture_id: &str, key: &str) -> String {
        client_segment_id(self.segment_generation(capture_id), key)
    }

    /// Record the final size of a daemon-recorded segment once its wav file
    /// closes. Unknown capture/segment ids are NOT errors — the session may
    /// have finished (and been taken) before the engine's close raced in.
    pub fn finish_local_segment(
        &self,
        capture_id: &str,
        segment_id: &str,
        bytes: u64,
    ) -> Result<(), CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let Some(session) = sessions.get_mut(capture_id) else {
            return Ok(());
        };
        let Some(meta) = session
            .segments
            .iter_mut()
            .find(|s| s.segment_id == segment_id)
        else {
            return Ok(());
        };
        meta.bytes = bytes;
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(())
    }

    pub fn set_subtitles(
        &self,
        capture_id: &str,
        content: String,
        format: String,
    ) -> Result<(), CaptureError> {
        self.set_subtitles_from(
            capture_id,
            None,
            content,
            format,
            CaptureWriter::Offline,
        )
    }

    pub(crate) fn set_subtitles_from(
        &self,
        capture_id: &str,
        generation: Option<&str>,
        content: String,
        format: String,
        writer: CaptureWriter<'_>,
    ) -> Result<(), CaptureError> {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        if session.playback_generation.as_deref() != generation {
            return Err(CaptureError::StaleGeneration);
        }
        authorize_writer(session, writer)?;
        session.subtitles = Some((content, format));
        write_manifest(session)?;
        self.stamp(capture_id);
        Ok(())
    }

    pub(crate) fn authorize_playback_writer(
        &self,
        capture_id: &str,
        writer: CaptureWriter<'_>,
    ) -> Result<(), CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(capture_id)
            .ok_or(CaptureError::UnknownSession)?;
        authorize_writer(session, writer)
    }

    /// The manager's `.capture` root (fixed at first `global()` call —
    /// per-process, NOT per-config). Lets tests and diagnostics locate
    /// session working dirs without re-deriving the OnceLock's root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Take the session out of the registry for finishing (or inspection).
    pub fn take(
        &self,
        capture_id: &str,
    ) -> Result<CaptureSession, CaptureError> {
        self.activity.lock().unwrap().remove(capture_id);
        self.sessions
            .lock()
            .unwrap()
            .remove(capture_id)
            .ok_or(CaptureError::UnknownSession)
    }

    /// Atomically remove a session for finishing and register that its working
    /// directory is still in use. The permit must live through audio fallback
    /// and cleanup; its drop makes every exit path release the count.
    pub(crate) fn take_for_finish(
        &self,
        capture_id: &str,
        request: FinishRequest,
        stop: impl FnOnce(),
    ) -> Result<
        Option<(CaptureSession, crate::episode_store::PendingFinish)>,
        CaptureError,
    > {
        let lifecycle = lifecycle_lock(capture_id);
        let _guard = lifecycle.lock().unwrap();
        {
            let sessions = self.sessions.lock().unwrap();
            let Some(session) = sessions.get(capture_id) else {
                return Ok(None);
            };
            match request {
                FinishRequest::Client(generation) => {
                    if session.playback_generation != generation {
                        return Err(CaptureError::StaleGeneration);
                    }
                }
                FinishRequest::Idle(limit) => {
                    let activity = self.activity.lock().unwrap();
                    if activity
                        .get(capture_id)
                        .is_some_and(|at| at.elapsed() < limit)
                    {
                        return Ok(None);
                    }
                }
            }
        }
        // Release both inner locks before the segment-close callback.
        stop();
        // Transfer the active session to its finish permit under the same
        // store lock that guards sync validation and recording deletion.
        let lock = crate::episode_store::store_lock(capture_id);
        let _serialized = lock.lock();
        let mut sessions = self.sessions.lock().unwrap();
        let Some(session) = sessions.remove(capture_id) else {
            return Ok(None);
        };
        self.activity.lock().unwrap().remove(capture_id);
        let permit = lock.register_finish();
        Ok(Some((session, permit)))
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

/// A terminal failure leaves a diagnostic and suppresses automatic retries
/// for that manifest generation. A successful start rearms recovery.
pub const FINISH_FAILED_MARKER: &str = "finish-failed.txt";
const FAILED_GENERATION_PREFIX: &str = "Capture manifest generation: ";

fn manifest_finish_failed(dir: &Path, generation: u32) -> bool {
    let path = dir.join(FINISH_FAILED_MARKER);
    let Ok(note) = std::fs::read_to_string(&path) else {
        return path.exists();
    };
    match note
        .lines()
        .next()
        .and_then(|line| line.strip_prefix(FAILED_GENERATION_PREFIX))
    {
        Some(saved) => saved.parse::<u32>() == Ok(generation),
        None => true, // Older daemons wrote an unversioned marker.
    }
}

pub(crate) fn record_finish_failure(
    manager: &CaptureManager,
    capture_id: &str,
    generation: u32,
    why: &str,
) {
    let lifecycle = lifecycle_lock(capture_id);
    let _guard = lifecycle.lock().unwrap();
    if manager.is_active(capture_id) {
        return;
    }
    let dir = manager.root().join(capture_id);
    let Ok(raw) = std::fs::read_to_string(dir.join(Manifest::FILE)) else {
        return;
    };
    let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) else {
        return;
    };
    // The replacement may have started and been claimed for finish already.
    // Check the durable generation even when there is no in-memory session.
    if manifest.segment_generation != generation {
        return;
    }
    write_finish_failure(&dir, generation, why);
}

fn write_finish_failure(dir: &Path, generation: u32, why: &str) {
    let note = format!(
        "{FAILED_GENERATION_PREFIX}{generation}\n\n\
         This capture could not be written to the library:\n\n{why}\n\n\
         Savi will not retry on its own. Watching the episode again resumes \
         this folder and tries once more. Deleting the folder is safe if the \
         recording is not worth keeping.\n",
    );
    let _ = std::fs::write(dir.join(FINISH_FAILED_MARKER), note);
}

/// The last finish releases its permit under the capture lifecycle lock.
/// Only a successful finish for the manifest still on disk may delete it.
pub(crate) fn complete_finish(
    manager: &CaptureManager,
    capture_id: &str,
    permit: crate::episode_store::PendingFinish,
    success: Option<u32>,
) {
    let lifecycle = lifecycle_lock(capture_id);
    let _guard = lifecycle.lock().unwrap();
    let Some(generation) = permit.complete(success) else {
        return;
    };
    if manager.is_active(capture_id) {
        return;
    }
    let dir = manager.root().join(capture_id);
    let Ok(raw) = std::fs::read_to_string(dir.join(Manifest::FILE)) else {
        return;
    };
    let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) else {
        return;
    };
    if manifest.segment_generation != generation
        || manifest_finish_failed(&dir, generation)
    {
        return;
    }
    if let Err(e) = std::fs::remove_dir_all(&dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi: could not remove finished capture dir {}: {e}",
                dir.display()
            );
        }
    }
}

pub(crate) fn finish_session_serialized(
    session: CaptureSession,
    library_dir: &Path,
) -> Result<FinishOutput, CaptureError> {
    let lock = crate::episode_store::store_lock(&session.capture_id);
    let result = {
        let _serialized = lock.lock();
        finish_session(session, library_dir)
    };
    // Never acquire a sibling episode's lock while this episode is held. Two
    // same-show finishes otherwise take A->B and B->A while propagating their
    // display names and deadlock permanently.
    if let Ok(output) = &result {
        if let (Some(show_id), Some(show)) =
            (output.show_id.as_deref(), output.show.as_deref())
        {
            crate::episode_store::EpisodeStore::refresh_show_name(
                library_dir,
                show_id,
                show,
            );
        }
    }
    result
}

/// A recorded segment paired with its measured wall-clock audio length.
/// MediaRecorder webm files frequently omit a header duration, so the
/// daemon measures it by decoding (`measure_audio_ms`) rather than probing.
#[derive(Debug, Clone)]
pub struct TimedSegment {
    pub meta: SegmentMeta,
    /// Wall-clock audio length in ms, as recorded (before tempo correction).
    pub audio_ms: i64,
}

impl TimedSegment {
    fn media_start(&self) -> i64 {
        self.meta.media_time_ms.max(0)
    }
    /// Media-time span = wall-clock length scaled back up by the playback
    /// rate (4s of audio recorded at 1.25x covers 5s of the episode).
    fn media_span(&self) -> i64 {
        (self.audio_ms as f64 * self.meta.rate as f64).round() as i64
    }
    fn media_end(&self) -> i64 {
        self.media_start() + self.media_span()
    }
}

/// Measure a segment's wall-clock audio length by decoding it. ffprobe's
/// header `duration` is unreliable for live MediaRecorder webm (the header
/// is written before the stream length is known), so we decode to `-f null`
/// and read the final reported time.
pub fn measure_audio_ms(path: &Path) -> Result<i64, CaptureError> {
    let output = crate::proc::tool("ffmpeg")
        .arg("-i")
        .arg(path)
        .args(["-f", "null", "-"])
        .output()?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    parse_last_time_ms(&stderr).ok_or_else(|| CaptureError::Ffmpeg {
        status: output.status.code().unwrap_or(-1),
        stderr: format!("could not measure duration of {}", path.display()),
    })
}

/// Last `time=HH:MM:SS.cc` token in ffmpeg's progress output → ms.
fn parse_last_time_ms(stderr: &str) -> Option<i64> {
    stderr
        .split("time=")
        .skip(1)
        .filter_map(|chunk| {
            parse_hhmmss_ms(chunk.split_whitespace().next().unwrap_or(""))
        })
        .last()
}

fn parse_hhmmss_ms(t: &str) -> Option<i64> {
    let parts: Vec<&str> = t.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let s: f64 = parts[2].parse().ok()?;
    Some(((h * 3600.0 + m * 60.0 + s) * 1000.0).round() as i64)
}

/// Collapse a set of media-time `(start, end)` ranges into disjoint, sorted
/// ranges. Sorts by start, then merges any range that overlaps OR is adjacent
/// to the running one (`start <= cur_end`, so back-to-back captures like
/// `(0, 5000)` + `(5000, 8000)` become one `(0, 8000)`). Used to turn the
/// per-segment media spans into the covered-range set [`condense`] filters
/// subtitle lines against.
pub(crate) fn merge_ranges(mut ranges: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    ranges.sort_by_key(|&(start, _)| start);
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(ranges.len());
    for (start, end) in ranges {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
}

/// Clip ONE subtitle line's audio out of the LIVE capture buffer — the
/// not-yet-finished `.capture/<captureId>/*.webm` segments — by media time, so
/// a card mined *while recording* gets audio before `finish_session` has
/// stitched a deliverable. Self-contained: the manifest carries both the
/// captured subtitle track (to find the line's source-time window) and the
/// segment media-time map (to locate that window in the recorded audio).
///
/// Best-effort — `Err` when there's no live capture, the line isn't in the
/// captured track, no segment covers it, or ffmpeg fails; the caller then just
/// leaves the card audio-less.
pub fn clip_line_from_live_capture(
    library_dir: &Path,
    capture_id: &str,
    line_text: &str,
    out_path: &Path,
) -> Result<(), CaptureError> {
    clip_line_from_live_capture_at(
        library_dir,
        capture_id,
        line_text,
        None,
        out_path,
    )
}

/// Automatic targets must identify the actual heard occurrence of repeated
/// text.
pub fn clip_line_from_live_capture_at(
    library_dir: &Path,
    capture_id: &str,
    line_text: &str,
    source_start_ms: Option<i64>,
    out_path: &Path,
) -> Result<(), CaptureError> {
    let dir = library_dir.join(".capture").join(capture_id);
    let manifest: Manifest = serde_json::from_str(&std::fs::read_to_string(
        dir.join(Manifest::FILE),
    )?)?;

    // The line's source-time window, from the capture's own subtitle track.
    let subs = manifest
        .subtitles
        .as_ref()
        .ok_or(CaptureError::NoSubtitles)?;
    let want = strip_ws(line_text);
    let line = crate::condense::parse_subtitles(&subs.content)?
        .into_iter()
        .find(|l| {
            strip_ws(&l.text) == want
                && source_start_ms.is_none_or(|at| l.start_ms == at)
        })
        .ok_or(CaptureError::NoSubtitles)?;
    let (ls, le) = (line.start_ms, line.end_ms);

    // The segment whose media-time span contains the line's start. A single cue
    // (~2-4s) almost always sits inside one segment; if it straddles a boundary
    // we clip from the one holding its start (ffmpeg clamps the tail to EOF).
    for s in &manifest.segments {
        let path = dir.join(&s.file);
        let audio_ms = match measure_audio_ms(&path) {
            Ok(ms) if ms > 0 => ms,
            _ => continue,
        };
        let media_start = s.media_time_ms.max(0);
        let rate = if s.rate > 0.0 { s.rate as f64 } else { 1.0 };
        let media_end = media_start + (audio_ms as f64 * rate).round() as i64;
        if media_start <= ls && ls < media_end {
            // Media offset → audio offset (media time is rate× wall-clock).
            let start_s = ((ls - media_start) as f64 / rate / 1000.0).max(0.0);
            let dur_s = (((le - ls) as f64 / rate) / 1000.0).max(0.05);
            return clip_audio(&path, start_s, dur_s, out_path);
        }
    }
    Err(CaptureError::NoSegments)
}

/// ffmpeg: extract `[start_s, start_s + dur_s]` of `src`'s audio as AAC/m4a
/// (matching the stitched deliverable's codec/container).
fn clip_audio(
    src: &Path,
    start_s: f64,
    dur_s: f64,
    out: &Path,
) -> Result<(), CaptureError> {
    let output = crate::proc::tool("ffmpeg")
        .args(["-y", "-ss", &format!("{start_s:.3}"), "-i"])
        .arg(src)
        .args([
            "-t",
            &format!("{dur_s:.3}"),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ])
        .arg(out)
        .output()?;
    if !output.status.success() {
        return Err(CaptureError::Ffmpeg {
            status: output.status.code().unwrap_or(-1),
            stderr: String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(400)
                .collect(),
        });
    }
    Ok(())
}

/// Strip all whitespace (Japanese cues have none; the DOM/SRT add stray
/// newlines / LRM marks) so an on-screen line matches a captured cue.
fn strip_ws(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Remove `[lo, hi)` from a set of disjoint media intervals, splitting an
/// interval the cut falls inside.
pub(crate) fn subtract_interval(
    intervals: Vec<(i64, i64)>,
    lo: i64,
    hi: i64,
) -> Vec<(i64, i64)> {
    let mut out = Vec::new();
    for (s, e) in intervals {
        if hi <= s || lo >= e {
            out.push((s, e));
        } else {
            if s < lo {
                out.push((s, lo));
            }
            if hi < e {
                out.push((hi, e));
            }
        }
    }
    out.into_iter().filter(|(s, e)| e > s).collect()
}

/// One CLIP to lay onto the media timeline: a (possibly trimmed) slice of a
/// segment, where its start lands, and the tempo correction. After
/// last-take-wins resolution a segment can yield several clips (the parts no
/// later take overwrote) or none (fully replaced). Pure — unit-tested
/// without ffmpeg.
#[derive(Debug, Clone, PartialEq)]
pub struct StitchStep {
    pub input: PathBuf,
    /// Media-time placement of this clip's start.
    pub delay_ms: i64,
    /// Wall-clock window kept from the SOURCE file: `[trim_start_ms,
    /// trim_end_ms)`.
    pub trim_start_ms: i64,
    pub trim_end_ms: i64,
    /// atempo factor (1/rate); None when rate == 1.0.
    pub atempo: Option<f32>,
}

/// Plan the stitch with **first-listen-wins** overlap resolution: a segment is
/// heard only where no EARLIER-recorded segment already covers the same media
/// time, so the first time you watch a line is what's kept — replaying it to
/// study (pause-and-repeat) never overwrites or doubles the captured audio.
/// Input order is recording order (earlier index wins). Pure.
pub fn plan_stitch(
    segments: &[TimedSegment],
) -> Result<Vec<StitchStep>, CaptureError> {
    for seg in segments {
        if !(0.5..=2.0).contains(&seg.meta.rate) {
            return Err(CaptureError::RateOutOfRange(seg.meta.rate));
        }
    }

    let mut steps = Vec::new();
    for (i, seg) in segments.iter().enumerate() {
        // This segment's winning media intervals = its range minus the range
        // of every segment recorded BEFORE it (an earlier take already claimed
        // that media time; this re-listen is dropped, not layered on top).
        let mut win = vec![(seg.media_start(), seg.media_end())];
        for earlier in &segments[..i] {
            win = subtract_interval(
                win,
                earlier.media_start(),
                earlier.media_end(),
            );
            if win.is_empty() {
                break;
            }
        }

        let atempo = if (seg.meta.rate - 1.0).abs() < f32::EPSILON {
            None
        } else {
            Some(1.0 / seg.meta.rate)
        };

        for (a, b) in win {
            // Media offset (m - start) maps to wall-clock (m - start)/rate in
            // the recorded (possibly sped-up) source.
            let to_src = |m: i64| {
                (((m - seg.media_start()) as f64) / seg.meta.rate as f64)
                    .round() as i64
            };
            steps.push(StitchStep {
                input: seg.meta.path.clone(),
                delay_ms: a,
                trim_start_ms: to_src(a).max(0),
                trim_end_ms: to_src(b),
                atempo,
            });
        }
    }

    steps.sort_by_key(|s| s.delay_ms);
    Ok(steps)
}

/// Reassemble the media timeline: every segment decoded, tempo-corrected,
/// delayed to its media-time offset, then mixed (segments don't overlap in
/// normal use; amix normalize=0 keeps levels if they ever do).
pub fn stitch_to_wav(
    steps: &[StitchStep],
    out_wav: &Path,
) -> Result<(), CaptureError> {
    if steps.is_empty() {
        return Err(CaptureError::NoSegments);
    }
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.arg("-y");
    for step in steps {
        cmd.arg("-i").arg(&step.input);
    }
    let mut filters = Vec::new();
    let mut labels = Vec::new();
    for (i, step) in steps.iter().enumerate() {
        let tempo = step
            .atempo
            .map(|t| format!("atempo={t:.6},"))
            .unwrap_or_default();
        let ts = step.trim_start_ms as f64 / 1000.0;
        let te = step.trim_end_ms as f64 / 1000.0;
        // atrim keeps this clip's wall-clock window, asetpts rebases its
        // timestamps to 0, atempo undoes the playback-rate speedup, then
        // adelay drops it at its media-time offset. After last-take-wins the
        // clips don't overlap, so the amix below never doubles audio.
        filters.push(format!(
            "[{i}:a]atrim=start={ts:.3}:end={te:.3},\
             asetpts=PTS-STARTPTS,{tempo}aresample=44100,\
             aformat=channel_layouts=stereo,adelay={d}:all=1[s{i}]",
            d = step.delay_ms
        ));
        labels.push(format!("[s{i}]"));
    }
    // Delay/mix can emit undefined timestamps on recent FFmpeg builds,
    // including with rate-corrected clips. The mix already includes timeline
    // silence, so derive encoder timestamps from its actual output samples.
    // Do this AFTER mixing: resetting each input alone does not fix it.
    filters.push(format!(
        "{}amix=inputs={}:duration=longest:normalize=0,asetpts=N/SR/TB[out]",
        labels.join(""),
        steps.len()
    ));
    let output = cmd
        .arg("-filter_complex")
        .arg(filters.join(";"))
        .args(["-map", "[out]"])
        .arg(out_wav)
        .output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(2000)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(CaptureError::Ffmpeg {
            status: output.status.code().unwrap_or(-1),
            stderr: tail,
        });
    }
    Ok(())
}

pub struct FinishOutput {
    pub condense: crate::condense::CondenseOutput,
    pub segments_stitched: usize,
    /// Relative library id of the finished episode: `<safeShow>/<safeEpisode>`
    /// (the new per-show layout). This is what the library API addresses the
    /// episode by, and what `post_capture_finish` reports as `episodeId`.
    pub library_id: String,
    /// Milliseconds of the episode timeline THIS session's segments covered —
    /// how much was actually watched-and-taped, before condensing. What
    /// [`suspicious_condense`] measures the kept audio against.
    pub covered_ms: i64,
    show_id: Option<String>,
    show: Option<String>,
}

/// The sanity check a 42 KB "episode" sailed straight past: a session that
/// taped 24 minutes condensed to 3.45 audible seconds (a mid-capture dead
/// tap), and the pipeline shipped it to the library — and then to the cloud —
/// without a word. `Some(message)` when the kept audio is absurdly small for
/// what was watched; the caller logs it loudly and stamps it on the finish
/// response, but the deliverable still ships (the check must never turn a
/// partial save into no save).
pub fn suspicious_condense(
    covered_ms: i64,
    kept_ms: i64,
    total_lines: usize,
) -> Option<String> {
    /// Below this much coverage the watch was a taste, not an episode — every
    /// outcome is plausible and the ratio test would only produce noise.
    const MIN_COVERED_MS: i64 = 5 * 60_000;
    /// A real episode keeps roughly a third to two-thirds of its runtime as
    /// dialogue. One twentieth is not an editorial outcome; it is a capture
    /// that mostly recorded nothing.
    const MIN_KEPT_FRACTION: f64 = 0.05;

    if covered_ms < MIN_COVERED_MS {
        return None;
    }
    let fraction = kept_ms as f64 / covered_ms as f64;
    if total_lines == 0 || fraction < MIN_KEPT_FRACTION {
        Some(format!(
            "condensed {:.1}s ({} lines) out of {:.1} minutes watched — the \
             recording was \
             probably silent for most of the session",
            kept_ms as f64 / 1000.0,
            total_lines,
            covered_ms as f64 / 60_000.0,
        ))
    } else {
        None
    }
}

/// Stitch this session into one media-time-true **take**, append it to the
/// durable per-episode store, and rebuild the condensed deliverable from all
/// enabled takes. Blocking — call via `spawn_blocking`.
///
/// Finishing no longer overwrites the episode: the same episode id appends a
/// new take (this watch session's audio + the media ranges it covers) to
/// `<library>/.episodes/<captureId>/`, then [`rebuild_deliverable`] re-cuts
/// `<library>/<safeShow>/<safeEpisode>.m4a` + `.sidecar.json` from the current
/// selection (first take wins overlaps by default). The caller manages the
/// capture working directory and any other finishes still using it.
pub fn finish_session(
    session: CaptureSession,
    library_dir: &Path,
) -> Result<FinishOutput, CaptureError> {
    use crate::episode_store::{now_ms, rebuild_deliverable, EpisodeStore};

    let (content, format) = session
        .subtitles
        .as_ref()
        .ok_or(CaptureError::NoSubtitles)?;
    let (content, format) = (content.clone(), format.clone());
    if session.segments.is_empty() {
        return Err(CaptureError::NoSegments);
    }

    // Measure each segment's audio length (needed for last-take-wins overlap
    // resolution WITHIN this session). A segment that can't be measured is
    // skipped rather than failing the whole episode — but the two ways that
    // happens are told apart, because they mean different things:
    //
    //   MISSING — the manifest names a file that isn't on disk. Until
    //   `begin_local_segment` started creating the file alongside the entry,
    //   this was the ordinary aftermath of a daemon restart mid-capture:
    //   segments announced but never written by the tap that died. ffmpeg on a
    //   nonexistent path is exit 254, and the old message blamed ffmpeg.
    //
    //   UNREADABLE — the file exists but ffmpeg can't get a duration from it: a
    //   header-only stump from a tap killed before its first flush, or a
    //   zero-length recording. Rare, and genuinely nothing to keep.
    let mut timed = Vec::new();
    let (mut missing, mut unreadable) = (0usize, 0usize);
    let mut silent = 0usize;
    for meta in &session.segments {
        // EMPTY is not UNREADABLE, and calling it so costs hours.
        //
        // Announcing a segment reserves its path with a zero-byte file (see
        // `announce_segment`), and the engine only writes a header once the
        // FIRST audio chunk arrives. So a still-empty file does not mean the
        // recording was damaged — it means the tap never delivered a sample,
        // and the question to ask is about the tap, not the file. Asked
        // anyway, ffmpeg answers "Invalid data found when processing input"
        // (-1094995529), which reads exactly like corruption and sends the
        // reader off to audit the wav writer. It happened.
        //
        // 44 bytes is the header alone: a writer that was created and never
        // fed. Same conclusion, same message.
        let size = std::fs::metadata(&meta.path).map(|m| m.len()).unwrap_or(0);
        if meta.path.exists() && size <= crate::capture_audio::WAV_HEADER_BYTES
        {
            silent += 1;
            eprintln!(
                "savi: segment {} is EMPTY ({size} bytes) — the tap delivered \
                 no audio for it; \
                 skipping. This is a CAPTURE problem, not a file problem: \
                  check that the tap \
                 matched the browser (the start line names the source app it \
                  found).",
                meta.segment_id,
            );
            continue;
        }
        if !meta.path.exists() {
            missing += 1;
            eprintln!(
                "savi: segment {} is MISSING on disk ({}) — announced but \
                 never \
                     written; skipping",
                meta.segment_id,
                meta.path.display()
            );
            continue;
        }
        match measure_audio_ms(&meta.path) {
            Ok(ms) if ms > 0 => timed.push(TimedSegment {
                meta: meta.clone(),
                audio_ms: ms,
            }),
            Ok(_) => {
                unreadable += 1;
                eprintln!(
                    "savi: segment {} has zero duration, skipping",
                    meta.segment_id
                );
            }
            Err(e) => {
                unreadable += 1;
                eprintln!(
                    "savi: could not measure segment {}: {e} — skipping",
                    meta.segment_id
                );
            }
        }
    }
    if timed.is_empty() {
        // Announced segments, none usable: say so loudly upstream rather than
        // finishing transcript-only as if recording had been off.
        return Err(CaptureError::AllSegmentsLost {
            announced: session.segments.len(),
            missing,
            unreadable,
            silent,
        });
    }

    // Append the take to the durable episode store (keyed by the STABLE
    // episode id, so a re-watch resumes the same store), then rebuild the
    // condensed deliverable from every enabled take.
    //
    // Everything from here down is ONE read-modify-write of the store, and it
    // is held under the store's lock because a second finish of the same
    // episode is routine, not exotic: the extension's service worker gets torn
    // down, restarts, finds its session gone, resumes this same working
    // directory and finishes again — while this finish is still condensing.
    // Without the lock the two interleave and one of the takes is dropped from
    // `take_order`, orphaning its audio. See `episode_store::store_lock`.
    let lock = crate::episode_store::store_lock(&session.capture_id);
    let (output, library_id, steps, covered_ms) = {
        let _serialized = lock.lock();
        let steps = plan_stitch(&timed)?;
        let take_audio = session.dir.join("take.m4a");
        stitch_to_wav(&steps, &take_audio)?;
        let covered = merge_ranges(
            timed
                .iter()
                .map(|s| (s.media_start(), s.media_end()))
                .collect(),
        );
        let covered_ms: i64 =
            covered.iter().map(|(start, end)| end - start).sum();
        let newer_format =
            lock.newer_capture_subtitle_format(session.segment_generation);
        let subtitle_format = newer_format.as_deref().unwrap_or(&format);
        let mut store = EpisodeStore::open_or_create(
            library_dir,
            &session.episode_id,
            &session.capture_id,
            session.show.clone(),
            session.show_id.clone(),
            session.title.clone(),
            session.lang.clone(),
            subtitle_format,
        )?;
        store.add_captured_take(
            &take_audio,
            covered,
            now_ms(),
            session.sync_owner.as_deref(),
        )?;
        if newer_format.is_none() {
            store.publish_subtitles(&content, &format)?;
            lock.note_capture_subtitles(session.segment_generation, &format);
        }
        let output = rebuild_deliverable(&store, library_dir)?;
        (output, store.library_id().to_string(), steps, covered_ms)
    };
    // Distinct segments that contributed at least one clip to THIS take (a
    // fully-replaced take contributes none; a split take still counts once).
    let segments_stitched = steps
        .iter()
        .map(|s| &s.input)
        .collect::<std::collections::HashSet<_>>()
        .len();
    Ok(FinishOutput {
        condense: output,
        segments_stitched,
        library_id,
        covered_ms,
        show_id: session.show_id,
        show: session.show,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_sweep_does_not_block_activity_while_a_segment_is_closing() {
        use std::sync::{mpsc, Arc};
        use std::time::{Duration, Instant};

        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: dir.path().join(".capture"),
        });
        // Hold the SECOND lock. A correctly ordered sweep must visibly own
        // sessions while waiting here. We require that positive observation,
        // rather than passing because a starved worker did nothing for 200 ms.
        let activity = manager.activity.lock().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let sweep_manager = Arc::clone(&manager);
        let sweep = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            sweep_manager.idle_ids(Duration::from_secs(90 * 60))
        });
        started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        let mut sessions_owned = false;
        while Instant::now() < until {
            if manager.sessions.try_lock().is_err() {
                sessions_owned = true;
                break;
            }
            std::thread::yield_now();
        }
        // Clean up even on a regression, so a reversed order fails instead
        // of hanging the suite. Scheduler starvation can fail, never pass.
        drop(activity);
        assert!(sweep.join().unwrap().is_empty());
        assert!(
            sessions_owned,
            "idle sweep must acquire sessions before waiting for activity"
        );
    }

    fn meta(id: &str, at_ms: i64, rate: f32) -> SegmentMeta {
        SegmentMeta {
            segment_id: id.into(),
            media_time_ms: at_ms,
            rate,
            path: PathBuf::from(format!("/tmp/{id}.webm")),
            bytes: 1,
        }
    }

    fn timed(id: &str, at_ms: i64, rate: f32, audio_ms: i64) -> TimedSegment {
        TimedSegment {
            meta: meta(id, at_ms, rate),
            audio_ms,
        }
    }

    /// (media start, media end, segment name) per clip — for rate-1 plans
    /// where media length equals the trimmed wall-clock length.
    fn clip_ranges(plan: &[StitchStep]) -> Vec<(i64, i64, String)> {
        plan.iter()
            .map(|s| {
                let name =
                    s.input.file_stem().unwrap().to_string_lossy().into_owned();
                (
                    s.delay_ms,
                    s.delay_ms + (s.trim_end_ms - s.trim_start_ms),
                    name,
                )
            })
            .collect()
    }

    #[test]
    fn plan_places_nonoverlapping_segments_whole_in_media_order() {
        // a at media 0 (1.25x, 4s wall = 5s media); b at media 8000 (1x, 2s).
        let plan = plan_stitch(&[
            timed("a", 0, 1.25, 4000),
            timed("b", 8000, 1.0, 2000),
        ])
        .unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].delay_ms, 0);
        assert_eq!(plan[0].atempo, Some(1.0 / 1.25));
        assert_eq!((plan[0].trim_start_ms, plan[0].trim_end_ms), (0, 4000));
        assert_eq!(plan[1].delay_ms, 8000);
        assert_eq!(plan[1].atempo, None);
        assert_eq!((plan[1].trim_start_ms, plan[1].trim_end_ms), (0, 2000));
    }

    #[test]
    fn plan_rejects_out_of_range_rates_as_timeline_suspect() {
        assert!(matches!(
            plan_stitch(&[timed("a", 0, 2.5, 1000)]).unwrap_err(),
            CaptureError::RateOutOfRange(_)
        ));
        assert!(matches!(
            plan_stitch(&[timed("a", 0, 0.4, 1000)]).unwrap_err(),
            CaptureError::RateOutOfRange(_)
        ));
    }

    #[test]
    fn replay_keeps_only_the_first_take_in_the_overlap() {
        // A covers 0..15000; B (recorded later) replays 5000..10000 — the
        // replay is ignored, the first listen (A) stays whole.
        let plan = plan_stitch(&[
            timed("A", 0, 1.0, 15000),
            timed("B", 5000, 1.0, 5000),
        ])
        .unwrap();
        assert_eq!(clip_ranges(&plan), vec![(0, 15000, "A".into())]);
        assert!(
            plan.iter().all(|s| !s.input.ends_with("B.webm")),
            "the replay contributes nothing"
        );
    }

    #[test]
    fn re_recording_the_same_span_keeps_the_first_take() {
        // B re-records A's exact range — the later take drops out, first wins.
        let plan =
            plan_stitch(&[timed("A", 0, 1.0, 5000), timed("B", 0, 1.0, 5000)])
                .unwrap();
        assert_eq!(plan.len(), 1);
        assert!(plan[0].input.ends_with("A.webm"));
    }

    #[test]
    fn first_take_wins_over_repeated_replays() {
        // A 0..15000; B and C each replay 5000..10000 to study — both ignored,
        // only the first listen (A) survives.
        let plan = plan_stitch(&[
            timed("A", 0, 1.0, 15000),
            timed("B", 5000, 1.0, 5000),
            timed("C", 5000, 1.0, 5000),
        ])
        .unwrap();
        assert!(
            plan.iter().all(|s| s.input.ends_with("A.webm")),
            "only the first take survives"
        );
        assert_eq!(clip_ranges(&plan), vec![(0, 15000, "A".into())]);
    }

    #[test]
    fn rate_corrected_later_take_trims_in_source_wall_clock() {
        // A (1x) covers 0..5000 first. B (1.25x) media start 4000, 4s wall = 5s
        // media → 4000..9000, recorded later. First-listen-wins: A keeps
        // 4000..5000, so B contributes only 5000..9000, trimmed in its sped-up
        // source.
        let plan = plan_stitch(&[
            timed("A", 0, 1.0, 5000),
            timed("B", 4000, 1.25, 4000),
        ])
        .unwrap();
        let a = plan.iter().find(|s| s.input.ends_with("A.webm")).unwrap();
        assert_eq!(
            (a.delay_ms, a.trim_start_ms, a.trim_end_ms, a.atempo),
            (0, 0, 5000, None)
        );
        let b = plan.iter().find(|s| s.input.ends_with("B.webm")).unwrap();
        // media 5000..9000 in B's source: (m - 4000) / 1.25 → 800..4000.
        assert_eq!(
            (b.delay_ms, b.trim_start_ms, b.trim_end_ms, b.atempo),
            (5000, 800, 4000, Some(1.0 / 1.25))
        );
    }

    #[test]
    fn parses_ffmpeg_progress_time() {
        assert_eq!(parse_hhmmss_ms("00:00:04.50"), Some(4500));
        assert_eq!(parse_hhmmss_ms("01:02:03.000"), Some(3_723_000));
        assert_eq!(parse_hhmmss_ms("nope"), None);
        assert_eq!(
            parse_last_time_ms(
                "x time=00:00:01.00 y\nz time=00:00:06.25 bitrate=1"
            ),
            Some(6250)
        );
    }

    #[test]
    fn merge_ranges_sorts_merges_overlapping_and_adjacent_keeps_gaps() {
        // Unsorted input with an overlap (2000..4000 ∩ 3000..5000), an
        // adjacent pair (5000..8000 touches 8000..9000), and a real gap.
        let merged = merge_ranges(vec![
            (8000, 9000),
            (0, 1000),
            (3000, 5000),
            (2000, 4000),
            (5000, 8000),
        ]);
        assert_eq!(merged, vec![(0, 1000), (2000, 9000)]);
        // Empty in → empty out; a single range is returned unchanged.
        assert_eq!(merge_ranges(vec![]), vec![]);
        assert_eq!(merge_ranges(vec![(10, 20)]), vec![(10, 20)]);
        // A range fully contained in another doesn't shrink the merged span.
        assert_eq!(
            merge_ranges(vec![(0, 10_000), (2000, 3000)]),
            vec![(0, 10_000)]
        );
    }

    #[test]
    fn manager_session_lifecycle_appends_and_takes() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr
            .start(
                "ep1".into(),
                None,
                None,
                Some("T".into()),
                Some("ja".into()),
                None,
                None,
            )
            .unwrap();

        mgr.append_chunk(&id, "seg0", 0, 1.0, b"abc").unwrap();
        // appended: meta ignored
        mgr.append_chunk(&id, "seg0", 999, 9.0, b"def").unwrap();
        mgr.append_chunk(&id, "seg1", 60_000, 1.25, b"xyz").unwrap();
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,000 --> 00:00:01,000\nhi\n".into(),
            "srt".into(),
        )
        .unwrap();

        let session = mgr.take(&id).unwrap();
        assert_eq!(session.segments.len(), 2);
        let seg0 = &session.segments[0];
        assert_eq!((seg0.media_time_ms, seg0.rate, seg0.bytes), (0, 1.0, 6));
        assert_eq!(std::fs::read(&seg0.path).unwrap(), b"abcdef");
        assert!(mgr.take(&id).is_err(), "take removes the session");
    }

    /// The manifest and the disk must agree from the moment a daemon-recorded
    /// segment is announced. Before this, `begin_local_segment` wrote the
    /// manifest entry but the file only appeared on the engine's first audio
    /// chunk — so a daemon that died in between (or during tap warm-up) left a
    /// manifest naming files that never existed. A restart's `reload` then
    /// resurrected those ghosts, and finish tripped over each with ffmpeg exit
    /// 254 (ENOENT): 419 times in one dogfood log; whole captures lost their
    /// audio and finished transcript-only with nothing said.
    #[test]
    fn begin_local_segment_creates_the_file_so_a_restart_reloads_no_ghosts() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr
            .start(
                "ep-ghost".into(),
                None,
                None,
                None,
                Some("ja".into()),
                None,
                None,
            )
            .unwrap();

        // Announce two segments and write audio to NEITHER — the exact state a
        // daemon dying mid-capture leaves behind.
        let (_, p0) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
        let (_, p1) = mgr.begin_local_segment(&id, "s1", 5_000, 1.0).unwrap();
        assert!(
            p0.exists(),
            "s0 must exist on disk the moment it's in the manifest"
        );
        assert!(
            p1.exists(),
            "s1 must exist on disk the moment it's in the manifest"
        );
        assert_eq!(
            std::fs::metadata(&p0).unwrap().len(),
            0,
            "empty until the engine writes a header"
        );

        // Re-announcing must not truncate a segment that already holds audio.
        std::fs::write(&p0, b"RIFF....some audio").unwrap();
        let (_, again) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
        assert_eq!(again, p0);
        assert_eq!(
            std::fs::read(&p0).unwrap(),
            b"RIFF....some audio",
            "idempotent announce is not a truncate"
        );

        // "Restart": a fresh manager over the same root reloads the manifest —
        // and every file it names is really there.
        let mgr2 = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        mgr2.reload().unwrap();
        let session = mgr2.take(&id).unwrap();
        assert_eq!(session.segments.len(), 2);
        for seg in &session.segments {
            assert!(
                seg.path.exists(),
                "reloaded manifest names a ghost: {}",
                seg.path.display()
            );
        }
    }

    /// Announced-but-lost is a different failure from never-recorded, and
    /// finish must say which: `NoSegments` (audio was off) finishes
    /// transcript-only quietly; `AllSegmentsLost` carries the counts so the
    /// route can warn the user that the audio they recorded is gone.
    #[test]
    fn finish_distinguishes_all_segments_lost_from_no_segments() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("sess");
        std::fs::create_dir_all(&dir).unwrap();
        let subs = Some((
            "1\n00:00:00,000 --> 00:00:01,000\nhi\n".to_string(),
            "srt".to_string(),
        ));

        // No segments at all → NoSegments, as before.
        let empty = CaptureSession {
            capture_id: "cap-empty".into(),
            sync_owner: None,
            episode_id: "ep".into(),
            show: None,
            show_id: None,
            title: None,
            lang: Some("ja".into()),
            dir: dir.clone(),
            segments: vec![],
            subtitles: subs.clone(),
            segment_generation: 0,
            playback_generation: None,
            audio: None,
            browser: None,
        };
        assert!(matches!(
            finish_session(empty, tmp.path()),
            Err(CaptureError::NoSegments)
        ));

        // Three announced, each lost a DIFFERENT way, because the three mean
        // different things to whoever reads the warning: missing = announced
        // and never written, empty = the tap delivered no audio into a
        // reserved file, unreadable = there are bytes and they are not a wav.
        // Only the last is a damaged recording; conflating the middle one with
        // it is what sent a real investigation into the wav writer.
        let silent = dir.join("g0-s1.wav");
        std::fs::write(&silent, b"").unwrap();
        let unreadable = dir.join("g0-s2.wav");
        // Bigger than a header, and not a wav: genuinely undecodable.
        std::fs::write(&unreadable, vec![0xABu8; 512]).unwrap();
        let lost = CaptureSession {
            capture_id: "cap-lost".into(),
            sync_owner: None,
            episode_id: "ep".into(),
            show: None,
            show_id: None,
            title: None,
            lang: Some("ja".into()),
            dir: dir.clone(),
            segments: vec![
                SegmentMeta {
                    segment_id: "g0-s0".into(),
                    media_time_ms: 0,
                    rate: 1.0,
                    path: dir.join("g0-s0.wav"),
                    bytes: 0,
                },
                SegmentMeta {
                    segment_id: "g0-s1".into(),
                    media_time_ms: 5_000,
                    rate: 1.0,
                    path: silent,
                    bytes: 0,
                },
                SegmentMeta {
                    segment_id: "g0-s2".into(),
                    media_time_ms: 10_000,
                    rate: 1.0,
                    path: unreadable,
                    bytes: 0,
                },
            ],
            subtitles: subs,
            segment_generation: 0,
            playback_generation: None,
            audio: None,
            browser: None,
        };
        match finish_session(lost, tmp.path()) {
            Err(CaptureError::AllSegmentsLost {
                announced,
                missing,
                unreadable,
                silent,
            }) => {
                assert_eq!(
                    (announced, missing, unreadable, silent),
                    (3, 1, 1, 1),
                    "each loss counted as the kind it actually is",
                );
            }
            Err(other) => panic!("expected AllSegmentsLost, got {other:?}"),
            Ok(_) => panic!("expected AllSegmentsLost, got a stitched episode"),
        }
    }

    #[test]
    fn finish_requires_subtitles_and_segments() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr
            .start("ep1".into(), None, None, None, None, None, None)
            .unwrap();
        mgr.append_chunk(&id, "s", 0, 1.0, b"x").unwrap();
        let session = mgr.take(&id).unwrap();
        assert!(matches!(
            finish_session(session, tmp.path()),
            Err(CaptureError::NoSubtitles)
        ));
    }

    #[test]
    fn start_recreates_the_working_dir_when_resuming_a_deleted_session() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr
            .start(
                "netflix:ep".into(),
                None,
                None,
                Some("T".into()),
                None,
                None,
                None,
            )
            .unwrap();
        let dir = tmp.path().join(".capture").join(&id);
        assert!(dir.exists());

        // Simulate a prior finish that removed the working dir but left the
        // session lingering in the in-memory map — the case that made a
        // restart fail with ENOENT on the next manifest write.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(!dir.exists());

        // Resuming must recreate the dir so the following writes succeed.
        mgr.start(
            "netflix:ep".into(),
            None,
            None,
            Some("T".into()),
            None,
            None,
            None,
        )
        .unwrap();
        assert!(dir.exists(), "resume must recreate the deleted working dir");
        mgr.set_subtitles(
            &id,
            "1\n00:00:01,000 --> 00:00:02,000\nx\n".into(),
            "srt".into(),
        )
        .expect("manifest write into the recreated dir must succeed");
    }

    #[test]
    fn suspicious_condense_flags_the_s01e09_stub() {
        // 24 minutes watched, 3.45 seconds kept, zero lines — the real numbers
        // that shipped to the library without a word.
        let msg =
            suspicious_condense(24 * 60_000, 3_450, 0).expect("must flag");
        assert!(msg.contains("3.5s"), "says what was kept: {msg}");
        assert!(msg.contains("24.0 minutes"), "says what was watched: {msg}");
    }

    #[test]
    fn suspicious_condense_flags_zero_lines_even_with_some_audio() {
        // Audio survived but no subtitle line did — still not an episode.
        assert!(suspicious_condense(20 * 60_000, 3 * 60_000, 0).is_some());
    }

    #[test]
    fn suspicious_condense_accepts_normal_ratios() {
        // 40 min watched → 16 min of dialogue kept: a typical condense.
        assert!(suspicious_condense(40 * 60_000, 16 * 60_000, 512).is_none());
        // Sparse-dialogue content: 10% kept is fine.
        assert!(suspicious_condense(40 * 60_000, 4 * 60_000, 80).is_none());
    }

    #[test]
    fn suspicious_condense_ignores_short_tastes() {
        // Two minutes sampled, little kept — every outcome is plausible; the
        // ratio test would only produce noise.
        assert!(suspicious_condense(2 * 60_000, 1_000, 0).is_none());
    }

    #[test]
    fn reload_skips_a_working_dir_whose_finish_failed() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join(".capture");
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: root.clone(),
        };
        // Two on-disk sessions; one's finish failed. Only the healthy one may
        // come back — resurrecting the failed one is the retry-forever loop
        // that produced six identical silent takes from one dead session.
        let failed = mgr
            .start("dead-ep".into(), None, None, None, None, None, None)
            .unwrap();
        let healthy = mgr
            .start("live-ep".into(), None, None, None, None, None, None)
            .unwrap();
        let claimed = mgr.take(&failed).unwrap();
        record_finish_failure(
            &mgr,
            &failed,
            claimed.segment_generation,
            "condense: nothing audible was captured",
        );

        let reborn = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: root.clone(),
        };
        reborn.reload().unwrap();
        assert!(
            reborn.take(&healthy).is_ok(),
            "healthy session must be recovered"
        );
        assert!(
            reborn.take(&failed).is_err(),
            "failed session must stay dormant"
        );
    }

    #[test]
    fn capture_legacy_chunk_cannot_append_to_a_restarted_wav() {
        let tmp = tempfile::tempdir().unwrap();
        let manager = CaptureManager::new(tmp.path());
        let id = manager
            .start("chunk-and-tap".into(), None, None, None, None, None, None)
            .unwrap();
        manager
            .append_chunk(&id, "s0", 0, 1.0, b"old-webm")
            .unwrap();
        let dir = manager.root().join(&id);
        assert_eq!(std::fs::read(dir.join("s0.webm")).unwrap(), b"old-webm");

        manager
            .start_scoped(
                "chunk-and-tap".into(),
                None,
                None,
                None,
                None,
                Some(true),
                None,
                None,
                Some("new-generation".into()),
            )
            .unwrap();
        let (key, wav) =
            manager.begin_local_segment(&id, "s0", 12000, 1.0).unwrap();
        let mut writer =
            crate::capture_audio::WavWriter::create(&wav, 16000).unwrap();
        writer.append(&[0.25; 400]).unwrap();
        manager
            .finish_local_segment(&id, &key, writer.finalize().unwrap())
            .unwrap();
        let manifest = dir.join(Manifest::FILE);
        let banked = std::fs::read(&wav).unwrap();
        let metadata = std::fs::read(&manifest).unwrap();

        assert!(matches!(
            manager.append_chunk(&id, "s0", 0, 1.0, b"delayed-webm"),
            Err(CaptureError::ChunkModeRequired)
        ));
        assert_eq!(std::fs::read(&wav).unwrap(), banked);
        assert_eq!(std::fs::read(&manifest).unwrap(), metadata);
    }

    #[test]
    fn capture_reload_ignores_a_superseded_finish_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let manager = manager_at(tmp.path());
        let start = || {
            manager
                .start(
                    "same-episode".into(),
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap()
        };
        let id = start();
        let (old, _old_permit) = manager
            .take_for_finish(&id, FinishRequest::Client(None), || {})
            .unwrap()
            .unwrap();
        start();

        let (key, wav) =
            manager.begin_local_segment(&id, "s0", 24000, 1.25).unwrap();
        let mut writer =
            crate::capture_audio::WavWriter::create(&wav, 16000).unwrap();
        writer.append(&[0.25; 400]).unwrap();
        let bytes = writer.finalize().unwrap();
        manager.finish_local_segment(&id, &key, bytes).unwrap();

        record_finish_failure(
            &manager,
            &id,
            old.segment_generation,
            "old error",
        );
        let marker = wav.parent().unwrap().join(FINISH_FAILED_MARKER);
        assert!(!marker.exists());
        let (_new, _new_permit) = manager
            .take_for_finish(&id, FinishRequest::Client(None), || {})
            .unwrap()
            .unwrap();
        record_finish_failure(
            &manager,
            &id,
            old.segment_generation,
            "late error",
        );
        assert!(!marker.exists());

        // Even if an old generation marker is left on disk, reload keys it
        // to the manifest it describes.
        write_finish_failure(
            wav.parent().unwrap(),
            old.segment_generation,
            "stale",
        );
        let reloaded = manager_at(tmp.path());
        reloaded.reload().unwrap();
        let recovered = reloaded.take(&id).unwrap();
        assert_ne!(recovered.segment_generation, old.segment_generation);
        assert_eq!(recovered.segments[0].path, wav);
        assert_eq!(recovered.segments[0].media_time_ms, 24000);
        assert_eq!(std::fs::metadata(wav).unwrap().len(), bytes);
    }

    #[test]
    fn re_watching_clears_the_finish_failure_and_rearms_recovery() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join(".capture");
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: root.clone(),
        };
        let id = mgr
            .start("ep1".into(), None, None, None, None, None, None)
            .unwrap();
        let dir = root.join(&id);
        let claimed = mgr.take(&id).unwrap();
        record_finish_failure(
            &mgr,
            &id,
            claimed.segment_generation,
            "disk full",
        );
        let marker = dir.join(FINISH_FAILED_MARKER);
        assert!(marker.exists());
        assert!(
            std::fs::read_to_string(&marker)
                .unwrap()
                .contains("disk full"),
            "the marker should say why, for whoever opens the folder"
        );

        // …and the promised recovery — watching the episode again — resumes
        // the same working dir and re-arms both finishing and reload.
        mgr.start("ep1".into(), None, None, None, None, None, None)
            .unwrap();
        assert!(
            !marker.exists(),
            "a fresh start must clear the failure marker"
        );
        let reborn = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: root.clone(),
        };
        reborn.reload().unwrap();
        assert!(
            reborn.take(&id).is_ok(),
            "cleared session must be recoverable again"
        );
    }

    #[test]
    fn finishing_does_not_delete_a_directory_a_restarted_capture_reclaimed() {
        // The founder's log: "wav create failed … No such file or directory",
        // repeating, while the episode itself finished fine. Finishing spends
        // seconds in ffmpeg; the still-playing tab restarts the capture inside
        // that window, and the finish then deleted the NEW session's directory
        // out from under a live recorder.
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr
            .start(
                "netflix:80220493".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .unwrap();
        let dir = mgr.root().join(&id);

        let (old, permit) = mgr
            .take_for_finish(&id, FinishRequest::Client(None), || {})
            .unwrap()
            .unwrap();

        mgr.start(
            "netflix:80220493".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        complete_finish(&mgr, &id, permit, Some(old.segment_generation));
        assert!(dir.join(Manifest::FILE).exists());
        let (_, path) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
        assert!(path.exists(), "the restart can open its first WAV");

        let (new, permit) = mgr
            .take_for_finish(&id, FinishRequest::Client(None), || {})
            .unwrap()
            .unwrap();
        complete_finish(&mgr, &id, permit, Some(new.segment_generation));
        assert!(!dir.exists(), "the completed restart can be reclaimed");
    }

    #[test]
    fn capture_overlapping_finish_releases_reclaim_only_a_successful_manifest()
    {
        for (id, newer_first, newer_succeeded) in [
            ("queued-older-first", false, true),
            ("queued-newer-first", true, true),
            ("queued-newer-failed", false, false),
            ("queued-failure-released-first", true, false),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let manager = CaptureManager::new(tmp.path());
            let start = || {
                manager
                    .start(id.into(), None, None, None, None, None, None)
                    .unwrap()
            };
            start();
            let take = || {
                manager
                    .take_for_finish(id, FinishRequest::Client(None), || {})
                    .unwrap()
                    .unwrap()
            };
            let (old, old_permit) = take();
            start();
            let (new, new_permit) = take();
            let dir = new.dir.clone();
            let old = (old_permit, Some(old.segment_generation));
            let generation = new.segment_generation;
            let new = (new_permit, newer_succeeded.then_some(generation));
            let terminal_failure = !newer_succeeded && newer_first;
            if terminal_failure {
                record_finish_failure(
                    &manager,
                    id,
                    generation,
                    "new finish failed",
                );
            }
            let (first, last) =
                if newer_first { (new, old) } else { (old, new) };
            complete_finish(&manager, id, first.0, first.1);
            assert!(
                dir.exists(),
                "the overlapping finish still needs its files"
            );
            complete_finish(&manager, id, last.0, last.1);
            assert_eq!(dir.exists(), !newer_succeeded, "{id}");
            if !newer_succeeded {
                assert!(dir.join(Manifest::FILE).exists());
                let reloaded = CaptureManager::new(tmp.path());
                reloaded.reload().unwrap();
                assert_eq!(reloaded.is_active(id), !terminal_failure);
            }
        }
    }

    fn ffmpeg_available() -> bool {
        crate::proc::tool("ffmpeg")
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    #[test]
    fn concurrent_same_show_finishes_do_not_deadlock_while_refreshing_names() {
        use std::sync::{mpsc, Arc, Barrier};

        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let library = tmp.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let manager = Arc::new(CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        });

        // Seed both sibling records so each name refresh must visit the other
        // episode. The old implementation held its own episode lock while
        // doing that, so the two finishes acquired A->B and B->A forever.
        for (capture_id, show) in
            [("deadlock-a", "Show A"), ("deadlock-b", "Show B")]
        {
            crate::episode_store::EpisodeStore::open_or_create(
                &library,
                capture_id,
                capture_id,
                Some(show.into()),
                Some("shared-show".into()),
                Some(capture_id.into()),
                Some("ja".into()),
                "srt",
            )
            .unwrap();
        }

        let tone = tmp.path().join("tone.wav");
        let generated = crate::proc::tool("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1:sample_rate=48000",
                "-y",
            ])
            .arg(&tone)
            .output()
            .unwrap();
        assert!(generated.status.success());

        let barrier = Arc::new(Barrier::new(2));
        let (done_tx, done_rx) = mpsc::channel();
        for (capture_id, show) in
            [("deadlock-a", "Show A"), ("deadlock-b", "Show B")]
        {
            let dir = manager.root().join(capture_id);
            std::fs::create_dir_all(&dir).unwrap();
            let input = dir.join("segment.wav");
            std::fs::copy(&tone, &input).unwrap();
            let session = CaptureSession {
                capture_id: capture_id.into(),
                sync_owner: None,
                episode_id: capture_id.into(),
                show: Some(show.into()),
                show_id: Some("shared-show".into()),
                title: Some(capture_id.into()),
                lang: Some("ja".into()),
                dir,
                segments: vec![SegmentMeta {
                    segment_id: "segment".into(),
                    media_time_ms: 0,
                    rate: 1.0,
                    path: input,
                    bytes: 0,
                }],
                subtitles: Some((
                    "1\n00:00:00,000 --> 00:00:00,800\nhello\n".into(),
                    "srt".into(),
                )),
                audio: None,
                browser: None,
                segment_generation: 0,
                playback_generation: None,
            };
            let library = library.clone();
            let barrier = Arc::clone(&barrier);
            let done_tx = done_tx.clone();
            std::thread::spawn(move || {
                barrier.wait();
                done_tx
                    .send(finish_session_serialized(session, &library).is_ok())
                    .unwrap();
            });
        }
        drop(done_tx);

        for _ in 0..2 {
            assert_eq!(
                done_rx.recv_timeout(std::time::Duration::from_secs(20)),
                Ok(true),
                "same-show finishes deadlocked while refreshing sibling \
                     metadata",
            );
        }
    }

    #[test]
    fn finish_failure_message_keeps_diagnostics_out_of_ui() {
        let error = CaptureError::Ffmpeg {
            status: 234,
            stderr: "sensitive/path Queue input is backward in time\n"
                .repeat(1000),
        };
        let message = finish_failure_message(&error);
        assert!(message.len() < 450);
        assert!(!message.contains("sensitive/path"));
        assert!(!message.contains("234"));
        assert!(message.contains("finish-failed.txt"));
        let tmp = tempfile::tempdir().unwrap();
        write_finish_failure(tmp.path(), 0, &error.to_string());
        let log =
            std::fs::read_to_string(tmp.path().join(FINISH_FAILED_MARKER))
                .unwrap();
        assert!(log.contains("Queue input is backward in time"));
    }

    #[test]
    fn stitch_slow_playback_and_replays_have_valid_timestamps() {
        if !ffmpeg_available() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let input = tmp.path().join("tone.wav");
        let generated = crate::proc::tool("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=4:sample_rate=48000",
                "-y",
            ])
            .arg(&input)
            .output()
            .unwrap();
        assert!(generated.status.success());
        for rate in [0.5, 0.75, 1.0, 1.25, 1.5, 2.0] {
            let make = |id: &str, at| TimedSegment {
                meta: SegmentMeta {
                    segment_id: id.into(),
                    media_time_ms: at,
                    rate,
                    path: input.clone(),
                    bytes: 0,
                },
                audio_ms: 4000,
            };
            // Late episode start, overlapping replay, then a separate segment.
            let steps = plan_stitch(&[
                make("first", 1_400_000),
                make("replay", 1_400_500),
                make("next", 1_410_000),
            ])
            .unwrap();
            let out = tmp.path().join(format!("{rate}.m4a"));
            stitch_to_wav(&steps, &out).unwrap();
            let actual = measure_audio_ms(&out).unwrap();
            let expected = 1_410_000 + (4000.0 * rate) as i64;
            assert!(
                (actual - expected).abs() < 150,
                "rate {rate}: duration {actual}, expected {expected}"
            );
            assert!(mean_volume_db(&out, 0.0, 1.0).unwrap() < -80.0);
            assert!(mean_volume_db(&out, 1400.2, 1400.6).unwrap() > -40.0);
            assert!(mean_volume_db(&out, 1410.2, 1410.6).unwrap() > -40.0);
        }
    }

    #[test]
    fn finish_stitches_segments_at_media_time_and_condenses() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let library = tmp.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };

        // Two 3s tone "segments": seg A at media 0ms, seg B at media 6000ms
        // (a 3s gap, as if the user paused). Subtitles span both segments.
        let id = mgr
            .start(
                "cap-ep".into(),
                Some("My Show".into()),
                None,
                Some("Captured".into()),
                Some("ja".into()),
                None,
                None,
            )
            .unwrap();
        for (name, freq, at) in [("a", 440, 0i64), ("b", 660, 6000i64)] {
            let wav = tmp.path().join(format!("{name}.wav"));
            let ok = crate::proc::tool("ffmpeg")
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=frequency={freq}:duration=3"),
                    "-y",
                ])
                .arg(&wav)
                .output()
                .unwrap();
            assert!(ok.status.success());
            mgr.append_chunk(&id, name, at, 1.0, &std::fs::read(&wav).unwrap())
                .unwrap();
        }
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n\n2\n00:00:06,500 \
                 --> 00:00:08,000\nadios amigo\n"
                .into(),
            "srt".into(),
        )
        .unwrap();

        let session = mgr.take(&id).unwrap();
        let out = finish_session(session, &library).unwrap();
        assert_eq!(out.segments_stitched, 2);
        assert_eq!(out.condense.total_lines, 2);

        // Per-show layout: <library>/<safeShow>/<safeEpisode>.m4a, NOT a flat
        // <episodeId>.m4a at the library root.
        assert_eq!(out.library_id, "My Show/Captured");
        let show_dir = library.join("My Show");
        assert!(
            show_dir.join("Captured.m4a").exists(),
            "expected per-show m4a"
        );
        assert!(
            !library.join("cap-ep.m4a").exists(),
            "flat path must NOT exist"
        );
        assert!(
            !library.join("Captured.m4a").exists(),
            "episode must live under the show dir"
        );

        // Sidecar metadata patched; both lines survived the stitch+condense
        // (line 2 lives entirely inside segment B's media-time placement —
        // if wall-clock concatenation had been used it would sit in silence).
        let sidecar: crate::condense::Sidecar = serde_json::from_str(
            &std::fs::read_to_string(show_dir.join("Captured.sidecar.json"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(sidecar.title.as_deref(), Some("Captured"));
        assert_eq!(sidecar.lang.as_deref(), Some("ja"));
        assert_eq!(sidecar.lines.len(), 2);
    }

    #[test]
    fn clips_a_line_from_the_live_capture_buffer() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        // A 3s tone "segment" recorded from media 0, with a cue at 500-2000ms
        // sitting inside it — exactly the mid-recording mine case.
        let id = mgr
            .start(
                "cap-live".into(),
                Some("Show".into()),
                None,
                Some("Ep".into()),
                Some("ja".into()),
                None,
                None,
            )
            .unwrap();
        let wav = tmp.path().join("a.wav");
        let ok = crate::proc::tool("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-y"])
            .arg(&wav)
            .output()
            .unwrap();
        assert!(ok.status.success());
        mgr.append_chunk(&id, "a", 0, 1.0, &std::fs::read(&wav).unwrap())
            .unwrap();
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n".into(),
            "srt".into(),
        )
        .unwrap();

        // The line is NOT in any finished deliverable (none exists) — clip it
        // straight from the live buffer by its cue window.
        let out = tmp.path().join("clip.m4a");
        clip_line_from_live_capture(tmp.path(), &id, "hola mundo", &out)
            .expect("live clip");
        assert!(out.exists(), "clip written");
        let ms = measure_audio_ms(&out).unwrap();
        assert!((1000..=2200).contains(&ms), "clip ~1.5s, got {ms}ms");
    }

    #[test]
    fn live_clip_errors_without_a_capture_or_matching_line() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("x.m4a");
        // No `.capture/<id>` at all → Err (no live capture for this episode).
        assert!(clip_line_from_live_capture(
            tmp.path(),
            "missing",
            "whatever",
            &out
        )
        .is_err());
        assert!(!out.exists());
    }

    #[test]
    fn finish_partial_capture_keeps_only_lines_with_captured_audio() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let library = tmp.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            activity: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };

        // Partial watch: two 3s segments with a LONG media gap between them —
        // audio at media 0..3000ms and 60000..63000ms, nothing in between. The
        // stitched timeline still runs to ~63s (segment B is delayed to 60s),
        // so the un-captured 30-32s line sits in real source time but over
        // silence: only the covered-range filter can drop it (EOF clamping
        // can't — it's well within the 63s stitched audio).
        let id = mgr
            .start(
                "partial".into(),
                Some("Show".into()),
                None,
                Some("Partial".into()),
                Some("es".into()),
                None,
                None,
            )
            .unwrap();
        for (name, freq, at) in [("a", 440, 0i64), ("b", 660, 60_000i64)] {
            let wav = tmp.path().join(format!("{name}.wav"));
            let ok = crate::proc::tool("ffmpeg")
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=frequency={freq}:duration=3"),
                    "-y",
                ])
                .arg(&wav)
                .output()
                .unwrap();
            assert!(ok.status.success());
            mgr.append_chunk(&id, name, at, 1.0, &std::fs::read(&wav).unwrap())
                .unwrap();
        }
        // Three lines: one in segment A's window, one in the un-captured gap,
        // one in segment B's window.
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,500 --> 00:00:02,000\nhola\n\n\
             2\n00:00:30,000 --> 00:00:32,000\nnadie escucha esto\n\n\
             3\n00:01:00,500 --> 00:01:02,000\nadios\n"
                .into(),
            "srt".into(),
        )
        .unwrap();

        let session = mgr.take(&id).unwrap();
        let out = finish_session(session, &library).unwrap();

        // Only the two captured lines survive; the gap line (30-32s) is gone.
        assert_eq!(
            out.condense.total_lines, 2,
            "gap line must be filtered out"
        );
        let show_dir = library.join("Show");
        let sidecar: crate::condense::Sidecar = serde_json::from_str(
            &std::fs::read_to_string(show_dir.join("Partial.sidecar.json"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            sidecar.lines.len(),
            2,
            "sidecar carries only the covered lines"
        );
        let texts: Vec<&str> =
            sidecar.lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(texts, vec!["hola", "adios"]);
        assert!(
            !texts.contains(&"nadie escucha esto"),
            "the un-captured gap line must not appear in the condensed sidecar"
        );
    }

    #[test]
    fn measure_audio_ms_reads_real_webm_duration() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let f = tmp.path().join("tone.webm");
        crate::proc::tool("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-y"])
            .arg(&f)
            .output()
            .unwrap();
        let ms = measure_audio_ms(&f).unwrap();
        assert!((2900..=3100).contains(&ms), "expected ~3000ms, got {ms}");
    }

    fn mean_volume_db(wav: &Path, start_s: f64, end_s: f64) -> Option<f64> {
        let out = crate::proc::tool("ffmpeg")
            .arg("-i")
            .arg(wav)
            .args([
                "-af",
                &format!("atrim=start={start_s}:end={end_s},volumedetect"),
                "-f",
                "null",
                "-",
            ])
            .output()
            .ok()?;
        let stderr = String::from_utf8_lossy(&out.stderr);
        stderr
            .split("mean_volume:")
            .nth(1)?
            .split_whitespace()
            .next()?
            .parse::<f64>()
            .ok()
    }

    #[test]
    fn first_listen_wins_over_a_later_silent_replay() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        // A: 6s of 440Hz at media 0 (the first listen). B: 2s of SILENCE at
        // media 2000, recorded later (a study replay). First-listen-wins keeps
        // A's tone across 2000..4000; the later silent take is dropped (the old
        // last-take-wins behavior would have blanked that region).
        let a = tmp.path().join("A.webm");
        crate::proc::tool("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-y"])
            .arg(&a)
            .output()
            .unwrap();
        let b = tmp.path().join("B.webm");
        crate::proc::tool("ffmpeg")
            .args([
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=stereo",
                "-t",
                "2",
                "-y",
            ])
            .arg(&b)
            .output()
            .unwrap();

        let segs = vec![
            TimedSegment {
                meta: SegmentMeta {
                    segment_id: "A".into(),
                    media_time_ms: 0,
                    rate: 1.0,
                    path: a,
                    bytes: 0,
                },
                audio_ms: 6000,
            },
            TimedSegment {
                meta: SegmentMeta {
                    segment_id: "B".into(),
                    media_time_ms: 2000,
                    rate: 1.0,
                    path: b,
                    bytes: 0,
                },
                audio_ms: 2000,
            },
        ];
        let plan = plan_stitch(&segs).unwrap();
        let out = tmp.path().join("stitched.wav");
        stitch_to_wav(&plan, &out).unwrap();

        let tone = mean_volume_db(&out, 0.2, 1.8).expect("tone region volume");
        let overlap =
            mean_volume_db(&out, 2.2, 3.8).expect("overlap region volume");
        assert!(tone > -30.0, "tone region should be loud, got {tone} dB");
        assert!(
            overlap > -30.0,
            "overlap should KEEP the first take's tone, got {overlap} dB"
        );
        // One take across both regions → levels ~equal, proving no doubling and
        // that the later silent replay didn't blank the first listen.
        assert!(
            (tone - overlap).abs() < 6.0,
            "overlap should match tone: {tone} vs {overlap}"
        );
    }

    // ── safe() / sanitize() key derivation ──────────────────────────────────

    #[test]
    fn safe_is_deterministic_and_filesystem_safe() {
        // Same id → same key (the whole basis of resume).
        assert_eq!(safe("netflix:80057281"), safe("netflix:80057281"));
        // Path separators and ':' become '_'.
        assert_eq!(safe("netflix:80057281"), "netflix_80057281");
        assert_eq!(safe("a/b\\c"), "a_b_c");
        // ALnum, '.', '-', '_' survive.
        assert_eq!(safe("host.com:my-slug_v2"), "host.com_my-slug_v2");
        // Runs of unsafe chars collapse to a single '_'.
        assert_eq!(safe("a::://b"), "a_b");
        // Spaces/unicode are not filesystem-portable as a *key*, so they fold.
        assert_eq!(safe("Show Title 日本"), "Show_Title_");
        // Never empty; '.'/'..' and all-dot inputs map to a stable placeholder.
        assert_eq!(safe(""), "_");
        assert_eq!(safe("."), "_");
        assert_eq!(safe(".."), "_");
        assert_eq!(safe("///"), "_");
        // No key ever contains a path separator.
        for id in ["a/b", "x:y", "..\\..\\etc", "", "."] {
            let key = safe(id);
            assert!(
                !key.contains('/') && !key.contains('\\'),
                "key {key:?} from {id:?} has a separator"
            );
            assert!(
                !key.is_empty() && key != "." && key != "..",
                "key {key:?} unsafe"
            );
        }
    }

    #[test]
    fn sanitize_keeps_spaces_and_unicode_but_strips_path_chars() {
        // Spaces + unicode survive (Japanese titles must round-trip).
        assert_eq!(
            sanitize("呪術廻戦 第1話").as_deref(),
            Some("呪術廻戦 第1話")
        );
        assert_eq!(sanitize("Breaking Bad").as_deref(), Some("Breaking Bad"));
        // Path separators and ':' fold to a space (then collapse via trim).
        assert_eq!(
            sanitize("Law & Order: SVU").as_deref(),
            Some("Law & Order  SVU")
        );
        assert_eq!(sanitize("a/b").as_deref(), Some("a b"));
        // Leading dot stripped (no hidden files / '..'); trailing dot stripped.
        assert_eq!(sanitize(".hidden").as_deref(), Some("hidden"));
        assert_eq!(sanitize("..").as_deref(), None);
        assert_eq!(sanitize("trailing.").as_deref(), Some("trailing"));
        // Empty / whitespace-only → None (caller falls back).
        assert_eq!(sanitize(""), None);
        assert_eq!(sanitize("   "), None);
        assert_eq!(sanitize("/"), None);
        // The result is always a single component.
        for label in ["a/b/c", ".x", "Law: Order", "  spaced  ", "日本/語"] {
            if let Some(s) = sanitize(label) {
                assert!(
                    !s.contains('/') && !s.contains('\\'),
                    "sanitized {s:?} has a separator"
                );
                assert!(
                    !s.starts_with('.'),
                    "sanitized {s:?} starts with a dot"
                );
            }
        }
    }

    // ── Manifest persistence + reload + resume ──────────────────────────────

    fn manager_at(root: &Path) -> CaptureManager {
        CaptureManager::new(root)
    }

    #[test]
    fn failed_playback_registration_retries_cleanly_after_reload() {
        use crate::capture_audio::{
            AudioEngine, WireSegmentMeta, WireSegmentOp,
        };

        let start = |id: &str, media_time_ms, rate| WireSegmentOp::Start {
            segment: WireSegmentMeta {
                segment_id: id.into(),
                media_time_ms,
                rate,
            },
        };
        for fail_manifest in [false, true] {
            let tmp = tempfile::tempdir().unwrap();
            let manager = manager_at(tmp.path());
            let id = manager
                .start("batch".into(), None, None, None, None, None, None)
                .unwrap();
            let dir = manager.root.join(&id);
            let engine = AudioEngine::new();
            engine
                .start(
                    &id,
                    Box::new(crate::tap::FakeCaptureSource::new(3)),
                    std::sync::Arc::new(|_, _| {}),
                )
                .unwrap();
            let submit = |ops: &[WireSegmentOp]| {
                engine.try_apply_ops(&id, 51, || {
                    manager.prepare_playback(&id, ops)
                })
            };
            let mut batch = vec![start("s0", 10_000, 1.0)];
            let blocker = if fail_manifest {
                dir.join("manifest.json.tmp")
            } else {
                batch.push(start("s1", 20_000, 1.0));
                dir.join("s1.wav")
            };
            let path = dir.join(Manifest::FILE);
            let before = std::fs::read(&path).unwrap();
            std::fs::create_dir(&blocker).unwrap();
            assert!(submit(&batch).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), before);
            assert!(manager.sessions.lock().unwrap()[&id].segments.is_empty());
            std::fs::remove_dir(blocker).unwrap();

            let retry = submit(&[start("s0", 60_000, 1.5)]).unwrap();
            assert!(retry.applied);
            assert_eq!(retry.last_seq, Some(51));
            engine.stop(&id);
            let restarted = manager_at(tmp.path());
            restarted.reload().unwrap();
            let saved = restarted.take(&id).unwrap();
            assert_eq!(saved.segments.len(), 1);
            let seg = &saved.segments[0];
            assert_eq!((seg.media_time_ms, seg.rate), (60_000, 1.5));
        }
    }

    /// A restarted capture must not inherit the previous session's media times.
    ///
    /// The extension builds a fresh `Segmenter` on every `start()`, and its ids
    /// restart at `s0`. The daemon keys sessions by a DETERMINISTIC captureId,
    /// so re-entering an episode resumes the same session — manifest and all —
    /// and `begin_local_segment` is idempotent on `segmentId`, returning the
    /// existing entry with the media time the FIRST session gave it.
    ///
    /// So session 2's `s0` gets session 1's wav path (overwriting its audio,
    /// since `WavWriter::create` truncates) while keeping session 1's
    /// `mediaTimeMs`. The take then files session-2 audio under first-session
    /// timestamps: the minutes actually watched land nowhere, and the minutes
    /// already covered are claimed twice with the wrong sound.
    #[test]
    fn a_restarted_capture_does_not_inherit_the_previous_sessions_media_times()
    {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = manager_at(tmp.path());

        // Session 1: the opening of the episode.
        let id = mgr
            .start(
                "netflix:ep".into(),
                None,
                None,
                None,
                None,
                Some(true),
                None,
            )
            .unwrap();
        let (first_key, first_path) =
            mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
        assert_eq!(
            first_key, "s0",
            "a fresh capture keeps the client's ids verbatim"
        );
        // It finishes when the user backs out. The working dir survives,
        // because the extension restarted the capture while the (slow) finish
        // was still running — see `complete_finish`.
        let _ = mgr.take(&id).unwrap();

        // Session 2: re-entering resumes the SAME capture, and the extension's
        // segment numbering has restarted — so this `s0` is a different
        // segment, 18:42 into the episode.
        let id2 = mgr
            .start(
                "netflix:ep".into(),
                None,
                None,
                None,
                None,
                Some(true),
                None,
            )
            .unwrap();
        assert_eq!(
            id2, id,
            "the captureId is deterministic, so the session resumes"
        );
        let (second_key, second_path) =
            mgr.begin_local_segment(&id2, "s0", 1_122_000, 1.0).unwrap();
        assert_ne!(
            second_key, first_key,
            "the resumed run's ids are namespaced apart"
        );
        assert_ne!(
            second_path, first_path,
            "session 2's segment must not write into session 1's wav — that \
                 truncates it away"
        );
        // The client still calls it `s0`, and must be told so —
        // `playback-state` reports the open segment back and the client
        // compares ids.
        assert_eq!(mgr.client_segment_id(&id2, &second_key), "s0");

        let session = mgr.take(&id2).unwrap();
        let new = session
            .segments
            .iter()
            .find(|s| s.segment_id == second_key)
            .unwrap();
        assert_eq!(
            new.media_time_ms, 1_122_000,
            "the segment must carry the media time it was actually recorded \
             at, not the \
             previous session's; otherwise this audio is filed under the wrong \
              minutes"
        );
        // Session 1's segment is still there, still pointing at its own audio.
        let old = session
            .segments
            .iter()
            .find(|s| s.segment_id == first_key)
            .unwrap();
        assert_eq!(old.media_time_ms, 0);
        assert_eq!(old.path, first_path);
    }

    #[test]
    fn manifest_round_trips_through_a_fresh_manager_reload() {
        let tmp = tempfile::tempdir().unwrap();
        let id = {
            let mgr = manager_at(tmp.path());
            let id = mgr
                .start(
                    "netflix:80057281".into(),
                    Some("Stranger Things".into()),
                    Some("netflix:80057281-show".into()),
                    Some("Chapter One".into()),
                    Some("ja".into()),
                    None,
                    None,
                )
                .unwrap();
            mgr.append_chunk(&id, "seg0", 0, 1.0, b"abc").unwrap();
            // append: bytes accumulate
            mgr.append_chunk(&id, "seg0", 0, 1.0, b"def").unwrap();
            mgr.append_chunk(&id, "seg1", 5_000, 1.25, b"xyz").unwrap();
            mgr.set_subtitles(
                &id,
                "1\n00:00:00,000 --> 00:00:01,000\nhola\n".into(),
                "srt".into(),
            )
            .unwrap();
            id
        };
        // captureId is deterministic from the episode id.
        assert_eq!(id, "netflix_80057281");

        // A brand-new manager on the same root recovers the session purely
        // from disk (the original manager is dropped, sessions map gone).
        let recovered = manager_at(tmp.path());
        recovered.reload().unwrap();
        let session = recovered.take(&id).unwrap();

        assert_eq!(session.episode_id, "netflix:80057281");
        assert_eq!(session.show.as_deref(), Some("Stranger Things"));
        assert_eq!(session.title.as_deref(), Some("Chapter One"));
        assert_eq!(session.lang.as_deref(), Some("ja"));
        assert_eq!(
            session.subtitles,
            Some((
                "1\n00:00:00,000 --> 00:00:01,000\nhola\n".into(),
                "srt".into()
            ))
        );
        assert_eq!(session.segments.len(), 2);
        let seg0 = &session.segments[0];
        assert_eq!(
            (
                seg0.segment_id.as_str(),
                seg0.media_time_ms,
                seg0.rate,
                seg0.bytes
            ),
            ("seg0", 0, 1.0, 6)
        );
        // Absolute path rebuilt under the working dir, bytes intact on disk.
        assert_eq!(seg0.path, session.dir.join("seg0.webm"));
        assert_eq!(std::fs::read(&seg0.path).unwrap(), b"abcdef");
        let seg1 = &session.segments[1];
        assert_eq!(
            (seg1.media_time_ms, seg1.rate, seg1.bytes),
            (5_000, 1.25, 3)
        );
    }

    #[test]
    fn start_twice_with_same_episode_resumes_and_accumulates_segments() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = manager_at(tmp.path());

        let id1 = mgr
            .start(
                "netflix:42".into(),
                Some("Show".into()),
                None,
                Some("Ep".into()),
                None,
                None,
                None,
            )
            .unwrap();
        mgr.append_chunk(&id1, "seg0", 0, 1.0, b"first").unwrap();

        // Same episode again → same captureId, NOT a fresh session.
        let id2 = mgr
            .start(
                "netflix:42".into(),
                Some("Show".into()),
                None,
                Some("Ep".into()),
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(id1, id2);
        mgr.append_chunk(&id2, "seg1", 10_000, 1.0, b"second")
            .unwrap();

        let session = mgr.take(&id1).unwrap();
        assert_eq!(session.segments.len(), 2, "resume appended, did not reset");
        assert_eq!(session.segments[0].segment_id, "seg0");
        // The resumed run's ids are namespaced by generation. The client
        // renumbers from scratch on every start, so taking its ids verbatim
        // would have made this second `seg1` collide with a first-run `seg1` —
        // inheriting its media time and truncating its audio.
        assert_eq!(session.segments[1].segment_id, "g1-seg1");
        assert_eq!(session.segments[1].media_time_ms, 10_000);
    }

    #[test]
    fn resume_from_disk_keeps_appending_to_the_same_dir() {
        // Watch half "today" (manager A, then dropped), half "tomorrow"
        // (a fresh manager reloads from disk and the second start resumes
        // the SAME working dir — segments from both sessions coexist).
        let tmp = tempfile::tempdir().unwrap();
        let dir_today = {
            let mgr = manager_at(tmp.path());
            let id = mgr
                .start(
                    "netflix:7".into(),
                    Some("S".into()),
                    None,
                    Some("E".into()),
                    None,
                    None,
                    None,
                )
                .unwrap();
            mgr.append_chunk(&id, "seg0", 0, 1.0, b"today").unwrap();
            // The manifest is now on disk; the manager (and its in-memory map)
            // goes out of scope at the end of this block, like a daemon exit.
            tmp.path().join(".capture").join("netflix_7")
        };

        let mgr_tomorrow = manager_at(tmp.path());
        let id = mgr_tomorrow
            .start(
                "netflix:7".into(),
                Some("S".into()),
                None,
                Some("E".into()),
                None,
                None,
                None,
            )
            .unwrap();
        mgr_tomorrow
            .append_chunk(&id, "seg1", 20_000, 1.0, b"tomorrow")
            .unwrap();

        let session = mgr_tomorrow.take(&id).unwrap();
        assert_eq!(session.dir, dir_today, "same working dir across sessions");
        assert_eq!(session.segments.len(), 2);
        assert_eq!(std::fs::read(&session.segments[0].path).unwrap(), b"today");
        assert_eq!(
            std::fs::read(&session.segments[1].path).unwrap(),
            b"tomorrow"
        );
    }

    /// An episode half-recorded by an OLDER daemon resumes safely.
    ///
    /// Its `manifest.json` has no `segmentGeneration` (and no `audio` /
    /// `browser`) at all. Those default to 0 / absent, so the existing segments
    /// keep their verbatim ids — and the resume still bumps the generation, so
    /// the second sitting cannot land on top of the first. That is the whole
    /// point: the users who need this fix are the ones with a half-recorded
    /// episode already on disk.
    #[test]
    fn a_manifest_from_before_generations_resumes_without_colliding() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".capture").join("netflix_old");
        std::fs::create_dir_all(&dir).unwrap();
        // Exactly what a pre-0.44.4 daemon wrote: no audio, no browser, no
        // segmentGeneration.
        std::fs::write(
            dir.join("manifest.json"),
            concat!(
                r#"{"#,
                "\n",
                r#"              "episodeId": "netflix:old","#,
                "\n",
                r#"              "captureId": "netflix_old","#,
                "\n",
                r#"              "show": "Old Show","#,
                "\n",
                r#"              "showId": null,"#,
                "\n",
                r#"              "title": "Ep","#,
                "\n",
                r#"              "lang": "es","#,
                "\n",
                r#"              "subtitles": null,"#,
                "\n",
                r#"              "segments": ["#,
                "\n",
                r#"                { "segmentId": "s0", "mediaTimeMs": 0, "#,
                r#""rate": 1.0, "bytes": 5, "file": "s0.wav" }"#,
                "\n",
                r#"              ]"#,
                "\n",
                r#"            }"#,
            ),
        )
        .unwrap();
        std::fs::write(dir.join("s0.wav"), b"first").unwrap();

        let mgr = manager_at(tmp.path());
        let id = mgr
            .start(
                "netflix:old".into(),
                None,
                None,
                None,
                None,
                Some(true),
                None,
            )
            .unwrap();

        // The second sitting's segmenter restarts at s0 — and must not land on
        // the first sitting's segment.
        let (key, path) =
            mgr.begin_local_segment(&id, "s0", 1_122_000, 1.0).unwrap();
        assert_eq!(key, "g1-s0", "the resume namespaced it");
        assert_eq!(
            mgr.client_segment_id(&id, &key),
            "s0",
            "…but the client still says s0"
        );

        let session = mgr.take(&id).unwrap();
        assert_eq!(session.segments.len(), 2);
        let old = session
            .segments
            .iter()
            .find(|s| s.segment_id == "s0")
            .unwrap();
        assert_eq!(old.media_time_ms, 0, "the old segment kept its stamp");
        assert_eq!(
            std::fs::read(&old.path).unwrap(),
            b"first",
            "and its audio"
        );
        let new = session
            .segments
            .iter()
            .find(|s| s.segment_id == "g1-s0")
            .unwrap();
        assert_eq!(new.media_time_ms, 1_122_000);
        assert_ne!(new.path, old.path);
        assert_ne!(new.path, path.with_file_name("s0.wav"));
    }
}
