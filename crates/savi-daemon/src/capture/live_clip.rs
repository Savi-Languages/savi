use super::*;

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
