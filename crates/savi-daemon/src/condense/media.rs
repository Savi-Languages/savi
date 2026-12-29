use super::*;

/// Above this many spans, one `filter_complex` invocation risks hitting
/// command-length and filter-graph limits, so we condense in batches and
/// stitch the batch files with the concat demuxer.
const SPANS_PER_BATCH: usize = 100;

/// Cut `spans` out of `input_audio` and concatenate them into `out_m4a`
/// (AAC). Small jobs run as a single `filter_complex` (one `atrim` per
/// span, then `concat`); jobs above [`SPANS_PER_BATCH`] spans are condensed
/// in batches to temp files next to `out_m4a`, then stitched losslessly
/// with the concat demuxer (`-f concat -c copy`). The parent directory of
/// `out_m4a` must already exist.
pub fn condense_audio(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
) -> Result<(), CondenseError> {
    condense_audio_batched(input_audio, spans, out_m4a, SPANS_PER_BATCH)
}

pub(super) fn condense_audio_batched(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
    batch_size: usize,
) -> Result<(), CondenseError> {
    if spans.is_empty() {
        return Err(CondenseError::NoSpans);
    }
    if spans.len() <= batch_size {
        condense_single_pass(input_audio, spans, out_m4a)?;
        index_in_place(out_m4a);
        return Ok(());
    }

    // Batch temp files live NEXT TO the output (not the OS temp dir): same
    // volume as the destination, and the daemon's out_dir is always
    // writable. Unique name so concurrent condenses can't collide.
    let parent = out_m4a
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let work_dir =
        parent.join(format!(".savi-condense-tmp-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&work_dir).map_err(|e| io_err(&work_dir, e))?;
    let result =
        condense_in_batches(input_audio, spans, out_m4a, batch_size, &work_dir);
    let _ = fs::remove_dir_all(&work_dir); // best-effort cleanup on both paths
    result?;
    index_in_place(out_m4a);
    Ok(())
}

fn condense_in_batches(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
    batch_size: usize,
    work_dir: &Path,
) -> Result<(), CondenseError> {
    let mut concat_list = String::new();
    for (i, chunk) in spans.chunks(batch_size).enumerate() {
        let part = work_dir.join(format!("batch-{i:04}.m4a"));
        condense_single_pass(input_audio, chunk, &part)?;
        // concat-demuxer line; a single quote in the path is escaped '\''.
        let escaped = part.display().to_string().replace('\'', "'\\''");
        concat_list.push_str(&format!("file '{escaped}'\n"));
    }
    let list_path = work_dir.join("concat.txt");
    fs::write(&list_path, concat_list).map_err(|e| io_err(&list_path, e))?;

    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
    ])
    .arg(&list_path)
    .args(["-c", "copy"])
    .args(FRAGMENT_ARGS)
    .arg(out_m4a);
    run_ffmpeg(cmd)
}

/// One ffmpeg invocation: trim every span out of the input's first audio
/// stream and concatenate, re-encoding to AAC.
fn condense_single_pass(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
) -> Result<(), CondenseError> {
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-y", "-i"])
        .arg(input_audio)
        .args([
            "-filter_complex",
            &build_filter_complex(spans),
            "-map",
            "[out]",
            "-c:a",
            "aac",
        ])
        // Also here, not only in the concat: `condense_audio_batched` returns
        // this pass DIRECTLY when the spans fit one batch, which is the common
        // case. Fragmenting only the concat left most real episodes
        // unfragmented.
        .args(FRAGMENT_ARGS)
        .arg(out_m4a);
    run_ffmpeg(cmd)
}

pub(super) fn run_ffmpeg(mut cmd: Command) -> Result<(), CondenseError> {
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            CondenseError::FfmpegNotFound
        } else {
            CondenseError::FfmpegSpawn(e)
        }
    })?;
    if output.status.success() {
        return Ok(());
    }
    Err(CondenseError::Ffmpeg {
        status: output.status.code().unwrap_or(-1),
        stderr: stderr_tail(&String::from_utf8_lossy(&output.stderr)),
    })
}

/// ffmpeg stderr can run to megabytes; the actual error is at the end.
fn stderr_tail(stderr: &str) -> String {
    const MAX_LEN: usize = 2000;
    let trimmed = stderr.trim();
    if trimmed.len() <= MAX_LEN {
        return trimmed.to_string();
    }
    let mut cut = trimmed.len() - MAX_LEN;
    while !trimmed.is_char_boundary(cut) {
        cut += 1;
    }
    format!("… {}", &trimmed[cut..])
}

/// `[0:a]atrim=…,asetpts=PTS-STARTPTS[s0];…;[s0][s1]concat=n=K:v=0:a=1[out]`
pub(super) fn build_filter_complex(spans: &[Span]) -> String {
    let mut filter = String::new();
    for (i, span) in spans.iter().enumerate() {
        filter.push_str(&format!(
            "[0:a]atrim=start={}:end={},asetpts=PTS-STARTPTS[s{i}];",
            format_seconds(span.start_ms),
            format_seconds(span.end_ms),
        ));
    }
    for i in 0..spans.len() {
        filter.push_str(&format!("[s{i}]"));
    }
    filter.push_str(&format!("concat=n={}:v=0:a=1[out]", spans.len()));
    filter
}

/// Milliseconds → ffmpeg seconds, e.g. `750` → `"0.750"`.
pub(super) fn format_seconds(ms: i64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

/// Source duration in ms via `ffprobe`, or `None` when ffprobe is missing
/// or fails — duration is an enhancement (end-clamping + reporting), never
/// a hard requirement.
pub fn probe_duration_ms(path: &Path) -> Option<i64> {
    let output = crate::proc::tool("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration"])
        .args(["-of", "default=noprint_wrappers=1:nokey=1"])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let seconds: f64 = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .ok()?;
    (seconds.is_finite() && seconds >= 0.0)
        .then_some((seconds * 1000.0).round() as i64)
}

pub(super) fn io_err(path: &Path, source: std::io::Error) -> CondenseError {
    CondenseError::Io {
        path: path.to_path_buf(),
        source,
    }
}

// ── Top level ────────────────────────────────────────────────────────────
