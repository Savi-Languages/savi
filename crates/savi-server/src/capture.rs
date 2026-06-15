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
    let output = std::process::Command::new("ffmpeg")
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
        .filter_map(|chunk| parse_hhmmss_ms(chunk.split_whitespace().next().unwrap_or("")))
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

/// Remove `[lo, hi)` from a set of disjoint media intervals, splitting an
/// interval the cut falls inside.
fn subtract_interval(intervals: Vec<(i64, i64)>, lo: i64, hi: i64) -> Vec<(i64, i64)> {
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
    /// Wall-clock window kept from the SOURCE file: `[trim_start_ms, trim_end_ms)`.
    pub trim_start_ms: i64,
    pub trim_end_ms: i64,
    /// atempo factor (1/rate); None when rate == 1.0.
    pub atempo: Option<f32>,
}

/// Plan the stitch with **last-take-wins** overlap resolution: a segment is
/// heard only where no LATER-recorded segment covers the same media time, so
/// replaying a line yields one clean copy (the most recent take) instead of
/// the takes summed on top of each other. Input order is recording order
/// (later index wins). Pure.
pub fn plan_stitch(segments: &[TimedSegment]) -> Result<Vec<StitchStep>, CaptureError> {
    for seg in segments {
        if !(0.5..=2.0).contains(&seg.meta.rate) {
            return Err(CaptureError::RateOutOfRange(seg.meta.rate));
        }
    }

    let mut steps = Vec::new();
    for (i, seg) in segments.iter().enumerate() {
        // This segment's winning media intervals = its range minus the range
        // of every segment recorded after it.
        let mut win = vec![(seg.media_start(), seg.media_end())];
        for later in &segments[i + 1..] {
            win = subtract_interval(win, later.media_start(), later.media_end());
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
            let to_src = |m: i64| (((m - seg.media_start()) as f64) / seg.meta.rate as f64).round() as i64;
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
        let ts = step.trim_start_ms as f64 / 1000.0;
        let te = step.trim_end_ms as f64 / 1000.0;
        // atrim keeps this clip's wall-clock window, asetpts rebases its
        // timestamps to 0, atempo undoes the playback-rate speedup, then
        // adelay drops it at its media-time offset. After last-take-wins the
        // clips don't overlap, so the amix below never doubles audio.
        filters.push(format!(
            "[{i}:a]atrim=start={ts:.3}:end={te:.3},asetpts=PTS-STARTPTS,{tempo}aresample=44100,aformat=channel_layouts=stereo,adelay={d}:all=1[s{i}]",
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

    // Measure each segment's audio length (needed for last-take-wins overlap
    // resolution). A tiny header-only blob that can't be measured is skipped
    // rather than failing the whole episode.
    let mut timed = Vec::new();
    for meta in &session.segments {
        match measure_audio_ms(&meta.path) {
            Ok(ms) if ms > 0 => timed.push(TimedSegment { meta: meta.clone(), audio_ms: ms }),
            Ok(_) => eprintln!("savi: segment {} has zero duration, skipping", meta.segment_id),
            Err(e) => eprintln!("savi: could not measure segment {}: {e} — skipping", meta.segment_id),
        }
    }
    if timed.is_empty() {
        return Err(CaptureError::NoSegments);
    }

    let steps = plan_stitch(&timed)?;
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

    // Distinct segments that contributed at least one clip (a fully-replaced
    // take contributes none; a split take still counts once).
    let segments_stitched = steps
        .iter()
        .map(|s| &s.input)
        .collect::<std::collections::HashSet<_>>()
        .len();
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

    fn timed(id: &str, at_ms: i64, rate: f32, audio_ms: i64) -> TimedSegment {
        TimedSegment { meta: meta(id, at_ms, rate), audio_ms }
    }

    /// (media start, media end, segment name) per clip — for rate-1 plans
    /// where media length equals the trimmed wall-clock length.
    fn clip_ranges(plan: &[StitchStep]) -> Vec<(i64, i64, String)> {
        plan.iter()
            .map(|s| {
                let name = s.input.file_stem().unwrap().to_string_lossy().into_owned();
                (s.delay_ms, s.delay_ms + (s.trim_end_ms - s.trim_start_ms), name)
            })
            .collect()
    }

    #[test]
    fn plan_places_nonoverlapping_segments_whole_in_media_order() {
        // a at media 0 (1.25x, 4s wall = 5s media); b at media 8000 (1x, 2s).
        let plan = plan_stitch(&[timed("a", 0, 1.25, 4000), timed("b", 8000, 1.0, 2000)]).unwrap();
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
    fn replay_keeps_only_the_later_take_in_the_overlap() {
        // A covers 0..15000; B (recorded later) replays 5000..10000.
        let plan = plan_stitch(&[timed("A", 0, 1.0, 15000), timed("B", 5000, 1.0, 5000)]).unwrap();
        assert_eq!(
            clip_ranges(&plan),
            vec![(0, 5000, "A".into()), (5000, 10000, "B".into()), (10000, 15000, "A".into())]
        );
    }

    #[test]
    fn fully_replayed_segment_contributes_nothing() {
        // B fully covers A's range — A drops out entirely.
        let plan = plan_stitch(&[timed("A", 0, 1.0, 5000), timed("B", 0, 1.0, 5000)]).unwrap();
        assert_eq!(plan.len(), 1);
        assert!(plan[0].input.ends_with("B.webm"));
    }

    #[test]
    fn last_of_several_replays_wins() {
        // A 0..15000; B and C both replay 5000..10000, C recorded last.
        let plan = plan_stitch(&[
            timed("A", 0, 1.0, 15000),
            timed("B", 5000, 1.0, 5000),
            timed("C", 5000, 1.0, 5000),
        ])
        .unwrap();
        assert!(plan.iter().all(|s| !s.input.ends_with("B.webm")), "B should be fully replaced");
        assert_eq!(
            clip_ranges(&plan),
            vec![(0, 5000, "A".into()), (5000, 10000, "C".into()), (10000, 15000, "A".into())]
        );
    }

    #[test]
    fn rate_corrected_replay_trims_in_source_wall_clock() {
        // A (1x) covers 0..10000. B (1.25x) media start 4000, 4s wall = 5s
        // media → covers 4000..9000, recorded later.
        let plan = plan_stitch(&[timed("A", 0, 1.0, 10000), timed("B", 4000, 1.25, 4000)]).unwrap();
        let a: Vec<_> = plan.iter().filter(|s| s.input.ends_with("A.webm")).collect();
        assert_eq!(a.len(), 2);
        assert_eq!((a[0].delay_ms, a[0].trim_start_ms, a[0].trim_end_ms), (0, 0, 4000));
        assert_eq!((a[1].delay_ms, a[1].trim_start_ms, a[1].trim_end_ms), (9000, 9000, 10000));
        let b = plan.iter().find(|s| s.input.ends_with("B.webm")).unwrap();
        assert_eq!(
            (b.delay_ms, b.trim_start_ms, b.trim_end_ms, b.atempo),
            (4000, 0, 4000, Some(1.0 / 1.25))
        );
    }

    #[test]
    fn parses_ffmpeg_progress_time() {
        assert_eq!(parse_hhmmss_ms("00:00:04.50"), Some(4500));
        assert_eq!(parse_hhmmss_ms("01:02:03.000"), Some(3_723_000));
        assert_eq!(parse_hhmmss_ms("nope"), None);
        assert_eq!(parse_last_time_ms("x time=00:00:01.00 y\nz time=00:00:06.25 bitrate=1"), Some(6250));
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

    #[test]
    fn measure_audio_ms_reads_real_webm_duration() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let f = tmp.path().join("tone.webm");
        std::process::Command::new("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-y"])
            .arg(&f)
            .output()
            .unwrap();
        let ms = measure_audio_ms(&f).unwrap();
        assert!((2900..=3100).contains(&ms), "expected ~3000ms, got {ms}");
    }

    fn mean_volume_db(wav: &Path, start_s: f64, end_s: f64) -> Option<f64> {
        let out = std::process::Command::new("ffmpeg")
            .arg("-i")
            .arg(wav)
            .args(["-af", &format!("atrim=start={start_s}:end={end_s},volumedetect"), "-f", "null", "-"])
            .output()
            .ok()?;
        let stderr = String::from_utf8_lossy(&out.stderr);
        stderr.split("mean_volume:").nth(1)?.trim().split_whitespace().next()?.parse::<f64>().ok()
    }

    #[test]
    fn replay_does_not_double_audio_in_the_overlap() {
        if !ffmpeg_available() {
            eprintln!("skipping: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        // A: 6s of 440Hz at media 0. B: 2s of SILENCE at media 2000, recorded
        // later. Last-take-wins means B's silence wins 2000..4000, so a correct
        // stitch is near-silent there instead of doubling A's tone (the old
        // amix-everything behavior would leave A's tone playing there).
        let a = tmp.path().join("A.webm");
        std::process::Command::new("ffmpeg")
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-y"])
            .arg(&a)
            .output()
            .unwrap();
        let b = tmp.path().join("B.webm");
        std::process::Command::new("ffmpeg")
            .args(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "2", "-y"])
            .arg(&b)
            .output()
            .unwrap();

        let segs = vec![
            TimedSegment {
                meta: SegmentMeta { segment_id: "A".into(), media_time_ms: 0, rate: 1.0, path: a, bytes: 0 },
                audio_ms: 6000,
            },
            TimedSegment {
                meta: SegmentMeta { segment_id: "B".into(), media_time_ms: 2000, rate: 1.0, path: b, bytes: 0 },
                audio_ms: 2000,
            },
        ];
        let plan = plan_stitch(&segs).unwrap();
        let out = tmp.path().join("stitched.wav");
        stitch_to_wav(&plan, &out).unwrap();

        let tone = mean_volume_db(&out, 0.2, 1.8).expect("tone region volume");
        let overlap = mean_volume_db(&out, 2.2, 3.8).expect("overlap region volume");
        assert!(tone > -30.0, "tone region should be loud, got {tone} dB");
        assert!(overlap < -60.0, "overlap should be near-silent (B won), got {overlap} dB");
        assert!(tone - overlap > 25.0, "doubling not prevented: tone {tone} vs overlap {overlap}");
    }
}
