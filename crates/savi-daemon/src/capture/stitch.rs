use super::*;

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
    pub(super) fn media_start(&self) -> i64 {
        self.meta.media_time_ms.max(0)
    }
    /// Media-time span = wall-clock length scaled back up by the playback
    /// rate (4s of audio recorded at 1.25x covers 5s of the episode).
    fn media_span(&self) -> i64 {
        (self.audio_ms as f64 * self.meta.rate as f64).round() as i64
    }
    pub(super) fn media_end(&self) -> i64 {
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
pub(super) fn parse_last_time_ms(stderr: &str) -> Option<i64> {
    stderr
        .split("time=")
        .skip(1)
        .filter_map(|chunk| {
            parse_hhmmss_ms(chunk.split_whitespace().next().unwrap_or(""))
        })
        .last()
}

pub(super) fn parse_hhmmss_ms(t: &str) -> Option<i64> {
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
