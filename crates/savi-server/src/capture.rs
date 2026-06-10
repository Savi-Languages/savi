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
//!   POST /api/capture/start    {episodeId, title?, lang?} → {captureId}
//!   POST /api/capture/chunk?captureId=&segmentId=&mediaTimeMs=&rate=
//!        raw body bytes (audio/webm from MediaRecorder; any
//!        ffmpeg-readable container works) — mediaTimeMs/rate are read
//!        from the FIRST chunk of a segment, ignored on appends
//!   POST /api/capture/subtitles {captureId, content, format: "srt"|"vtt"}
//!   POST /api/capture/finish   {captureId} → stitch → condense → episode
//!
//! Rate handling: a segment recorded at rate R plays R× faster than media
//! time; atempo=1/R stretches it back. ffmpeg's atempo supports 0.5–2.0 —
//! rates outside [0.5, 2.0] mark the segment timeline-suspect (rejected
//! with a clear error; Whisper-fallback alignment is a later concern).

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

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
    pub episode_id: String,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub dir: PathBuf,
    pub segments: Vec<SegmentMeta>,
    pub subtitles: Option<(String, String)>, // (content, format)
}

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("unknown capture session")]
    UnknownSession,
    #[error("capture has no subtitles — POST /api/capture/subtitles first")]
    NoSubtitles,
    #[error("capture has no audio segments")]
    NoSegments,
    #[error("segment rate {0} outside atempo range 0.5-2.0 — timeline-suspect")]
    RateOutOfRange(f32),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("ffmpeg failed ({status}): {stderr}")]
    Ffmpeg { status: i32, stderr: String },
    #[error("condense: {0}")]
    Condense(#[from] savi_core::condense::CondenseError),
}

/// In-memory session registry. Daemon-scale (one user, a handful of
/// concurrent captures); sessions die with the process — the extension
/// restarts a capture if the daemon restarted mid-episode.
pub struct CaptureManager {
    sessions: Mutex<HashMap<String, CaptureSession>>,
    root: PathBuf,
}

static MANAGER: OnceLock<CaptureManager> = OnceLock::new();

impl CaptureManager {
    /// Global accessor; `root` is only used on first call (library/.capture).
    pub fn global(root: &Path) -> &'static CaptureManager {
        MANAGER.get_or_init(|| CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            root: root.join(".capture"),
        })
    }

    pub fn start(
        &self,
        episode_id: String,
        title: Option<String>,
        lang: Option<String>,
    ) -> Result<String, CaptureError> {
        let capture_id = uuid::Uuid::new_v4().simple().to_string();
        let dir = self.root.join(&capture_id);
        std::fs::create_dir_all(&dir)?;
        let session = CaptureSession {
            capture_id: capture_id.clone(),
            episode_id,
            title,
            lang,
            dir,
            segments: Vec::new(),
            subtitles: None,
        };
        self.sessions.lock().unwrap().insert(capture_id.clone(), session);
        Ok(capture_id)
    }

    /// First chunk of a segment creates it (recording mediaTimeMs + rate);
    /// later chunks with the same segment_id append bytes.
    pub fn append_chunk(
        &self,
        capture_id: &str,
        segment_id: &str,
        media_time_ms: i64,
        rate: f32,
        bytes: &[u8],
    ) -> Result<u64, CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions.get_mut(capture_id).ok_or(CaptureError::UnknownSession)?;

        let existing = session.segments.iter_mut().find(|s| s.segment_id == segment_id);
        let path = match existing {
            Some(meta) => {
                meta.bytes += bytes.len() as u64;
                meta.path.clone()
            }
            None => {
                let path = session.dir.join(format!("{segment_id}.webm"));
                session.segments.push(SegmentMeta {
                    segment_id: segment_id.to_string(),
                    media_time_ms,
                    rate,
                    path: path.clone(),
                    bytes: bytes.len() as u64,
                });
                path
            }
        };
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        file.write_all(bytes)?;
        Ok(bytes.len() as u64)
    }

    pub fn set_subtitles(
        &self,
        capture_id: &str,
        content: String,
        format: String,
    ) -> Result<(), CaptureError> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions.get_mut(capture_id).ok_or(CaptureError::UnknownSession)?;
        session.subtitles = Some((content, format));
        Ok(())
    }

    /// Take the session out of the registry for finishing (or inspection).
    pub fn take(&self, capture_id: &str) -> Result<CaptureSession, CaptureError> {
        self.sessions
            .lock()
            .unwrap()
            .remove(capture_id)
            .ok_or(CaptureError::UnknownSession)
    }
}

/// The stitch plan for one segment: where it lands on the media timeline
/// and the tempo correction that maps recorded time back to media time.
/// Pure — unit-tested without ffmpeg.
#[derive(Debug, Clone, PartialEq)]
pub struct StitchStep {
    pub input: PathBuf,
    pub delay_ms: i64,
    /// atempo factor (1/rate); None when rate == 1.0.
    pub atempo: Option<f32>,
}

pub fn plan_stitch(segments: &[SegmentMeta]) -> Result<Vec<StitchStep>, CaptureError> {
    let mut sorted: Vec<&SegmentMeta> = segments.iter().collect();
    sorted.sort_by_key(|s| s.media_time_ms);
    sorted
        .into_iter()
        .map(|s| {
            if !(0.5..=2.0).contains(&s.rate) {
                return Err(CaptureError::RateOutOfRange(s.rate));
            }
            Ok(StitchStep {
                input: s.path.clone(),
                delay_ms: s.media_time_ms.max(0),
                atempo: if (s.rate - 1.0).abs() < f32::EPSILON {
                    None
                } else {
                    Some(1.0 / s.rate)
                },
            })
        })
        .collect()
}

/// Reassemble the media timeline: every segment decoded, tempo-corrected,
/// delayed to its media-time offset, then mixed (segments don't overlap in
/// normal use; amix normalize=0 keeps levels if they ever do).
pub fn stitch_to_wav(steps: &[StitchStep], out_wav: &Path) -> Result<(), CaptureError> {
    if steps.is_empty() {
        return Err(CaptureError::NoSegments);
    }
    let mut cmd = std::process::Command::new("ffmpeg");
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
        filters.push(format!(
            "[{i}:a]{tempo}aresample=44100,aformat=channel_layouts=stereo,adelay={d}:all=1[s{i}]",
            d = step.delay_ms
        ));
        labels.push(format!("[s{i}]"));
    }
    filters.push(format!(
        "{}amix=inputs={}:duration=longest:normalize=0[out]",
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
        let tail: String = stderr.chars().rev().take(2000).collect::<String>().chars().rev().collect();
        return Err(CaptureError::Ffmpeg {
            status: output.status.code().unwrap_or(-1),
            stderr: tail,
        });
    }
    Ok(())
}

pub struct FinishOutput {
    pub condense: savi_core::condense::CondenseOutput,
    pub segments_stitched: usize,
}

/// Stitch + condense + clean up. Blocking — call via `spawn_blocking`.
pub fn finish_session(
    session: CaptureSession,
    library_dir: &Path,
) -> Result<FinishOutput, CaptureError> {
    let (content, format) = session.subtitles.as_ref().ok_or(CaptureError::NoSubtitles)?;
    if session.segments.is_empty() {
        return Err(CaptureError::NoSegments);
    }

    let steps = plan_stitch(&session.segments)?;
    let stitched = session.dir.join("stitched.wav");
    stitch_to_wav(&steps, &stitched)?;

    let subs_path = session.dir.join(format!("subs.{format}"));
    std::fs::write(&subs_path, content)?;

    let output =
        savi_core::condense::condense(&subs_path, &stitched, library_dir, &session.episode_id)?;

    // Patch sidecar metadata like /api/ingest does.
    let sidecar_path = library_dir.join(format!("{}.sidecar.json", session.episode_id));
    if let Ok(raw) = std::fs::read_to_string(&sidecar_path) {
        if let Ok(mut sidecar) = serde_json::from_str::<savi_core::condense::Sidecar>(&raw) {
            if session.title.is_some() {
                sidecar.title = session.title.clone();
            }
            if session.lang.is_some() {
                sidecar.lang = session.lang.clone();
            }
            if let Ok(pretty) = serde_json::to_string_pretty(&sidecar) {
                let _ = std::fs::write(&sidecar_path, pretty);
            }
        }
    }

    let segments_stitched = steps.len();
    let _ = std::fs::remove_dir_all(&session.dir);
    Ok(FinishOutput { condense: output, segments_stitched })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(id: &str, at_ms: i64, rate: f32) -> SegmentMeta {
        SegmentMeta {
            segment_id: id.into(),
            media_time_ms: at_ms,
            rate,
            path: PathBuf::from(format!("/tmp/{id}.webm")),
            bytes: 1,
        }
    }

    #[test]
    fn plan_sorts_by_media_time_and_computes_atempo() {
        let plan = plan_stitch(&[meta("b", 5000, 1.0), meta("a", 0, 1.25)]).unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].delay_ms, 0);
        assert_eq!(plan[0].atempo, Some(1.0 / 1.25));
        assert_eq!(plan[1].delay_ms, 5000);
        assert_eq!(plan[1].atempo, None);
    }

    #[test]
    fn plan_rejects_out_of_range_rates_as_timeline_suspect() {
        let err = plan_stitch(&[meta("a", 0, 2.5)]).unwrap_err();
        assert!(matches!(err, CaptureError::RateOutOfRange(_)));
        let err = plan_stitch(&[meta("a", 0, 0.4)]).unwrap_err();
        assert!(matches!(err, CaptureError::RateOutOfRange(_)));
    }

    #[test]
    fn manager_session_lifecycle_appends_and_takes() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr.start("ep1".into(), Some("T".into()), Some("ja".into())).unwrap();

        mgr.append_chunk(&id, "seg0", 0, 1.0, b"abc").unwrap();
        mgr.append_chunk(&id, "seg0", 999, 9.0, b"def").unwrap(); // appended: meta ignored
        mgr.append_chunk(&id, "seg1", 60_000, 1.25, b"xyz").unwrap();
        mgr.set_subtitles(&id, "1\n00:00:00,000 --> 00:00:01,000\nhi\n".into(), "srt".into())
            .unwrap();

        let session = mgr.take(&id).unwrap();
        assert_eq!(session.segments.len(), 2);
        let seg0 = &session.segments[0];
        assert_eq!((seg0.media_time_ms, seg0.rate, seg0.bytes), (0, 1.0, 6));
        assert_eq!(std::fs::read(&seg0.path).unwrap(), b"abcdef");
        assert!(mgr.take(&id).is_err(), "take removes the session");
    }

    #[test]
    fn finish_requires_subtitles_and_segments() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = CaptureManager {
            sessions: Mutex::new(HashMap::new()),
            root: tmp.path().join(".capture"),
        };
        let id = mgr.start("ep1".into(), None, None).unwrap();
        mgr.append_chunk(&id, "s", 0, 1.0, b"x").unwrap();
        let session = mgr.take(&id).unwrap();
        assert!(matches!(
            finish_session(session, tmp.path()),
            Err(CaptureError::NoSubtitles)
        ));
    }

    fn ffmpeg_available() -> bool {
        std::process::Command::new("ffmpeg")
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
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
            root: tmp.path().join(".capture"),
        };

        // Two 3s tone "segments": seg A at media 0ms, seg B at media 6000ms
        // (a 3s gap, as if the user paused). Subtitles span both segments.
        let id = mgr.start("cap-ep".into(), Some("Captured".into()), Some("ja".into())).unwrap();
        for (name, freq, at) in [("a", 440, 0i64), ("b", 660, 6000i64)] {
            let wav = tmp.path().join(format!("{name}.wav"));
            let ok = std::process::Command::new("ffmpeg")
                .args(["-f", "lavfi", "-i", &format!("sine=frequency={freq}:duration=3"), "-y"])
                .arg(&wav)
                .output()
                .unwrap();
            assert!(ok.status.success());
            mgr.append_chunk(&id, name, at, 1.0, &std::fs::read(&wav).unwrap()).unwrap();
        }
        mgr.set_subtitles(
            &id,
            "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n\n2\n00:00:06,500 --> 00:00:08,000\nadios amigo\n"
                .into(),
            "srt".into(),
        )
        .unwrap();

        let session = mgr.take(&id).unwrap();
        let out = finish_session(session, &library).unwrap();
        assert_eq!(out.segments_stitched, 2);
        assert_eq!(out.condense.total_lines, 2);
        assert!(library.join("cap-ep.m4a").exists());

        // Sidecar metadata patched; both lines survived the stitch+condense
        // (line 2 lives entirely inside segment B's media-time placement —
        // if wall-clock concatenation had been used it would sit in silence).
        let sidecar: savi_core::condense::Sidecar =
            serde_json::from_str(&std::fs::read_to_string(library.join("cap-ep.sidecar.json")).unwrap())
                .unwrap();
        assert_eq!(sidecar.title.as_deref(), Some("Captured"));
        assert_eq!(sidecar.lang.as_deref(), Some("ja"));
        assert_eq!(sidecar.lines.len(), 2);
    }
}
