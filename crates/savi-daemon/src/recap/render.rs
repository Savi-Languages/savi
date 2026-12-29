use super::*;

/// Above this many segments, one `filter_complex` invocation risks hitting
/// command-length and filter-graph limits, so we assemble in batches and
/// stitch the batch files with the concat demuxer (same pattern as
/// `condense.rs`, just with a re-encode at the stitch).
const SEGMENTS_PER_BATCH: usize = 50;

/// Every segment is normalized to this before concat: clip and silence
/// streams must agree on sample format/rate/layout or `concat` rejects the
/// graph. 44.1 kHz stereo fltp is AAC's home turf.
const AFORMAT: &str =
    "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo";

/// Assemble a planned reel from the condensed episode audio into `out_m4a`
/// (AAC). Clips are cut with `atrim` against the condensed timeline;
/// silences are generated with `anullsrc`; every segment is normalized via
/// [`AFORMAT`] and the lot is concatenated WITH A RE-ENCODE (`-c:a aac`,
/// never `-c copy` — clip/silence parameter mismatches make copy brittle).
/// Jobs above [`SEGMENTS_PER_BATCH`] segments are assembled in batches to
/// temp files next to `out_m4a`, then stitched with the concat demuxer —
/// still re-encoding the final concat. The parent directory of `out_m4a`
/// must already exist.
pub fn build_reel(
    condensed_audio: &Path,
    plan: &[ReelSegment],
    out_m4a: &Path,
) -> Result<(), RecapError> {
    build_reel_batched(condensed_audio, plan, out_m4a, SEGMENTS_PER_BATCH)
}

pub(super) fn build_reel_batched(
    condensed_audio: &Path,
    plan: &[ReelSegment],
    out_m4a: &Path,
    batch_size: usize,
) -> Result<(), RecapError> {
    if plan.is_empty() {
        return Err(RecapError::EmptyPlan);
    }
    for (index, segment) in plan.iter().enumerate() {
        if segment.duration_ms() <= 0 {
            return Err(RecapError::InvalidSegment {
                index,
                segment: *segment,
            });
        }
    }
    if plan.len() <= batch_size {
        assemble_single_pass(condensed_audio, plan, out_m4a)?;
        crate::condense::index_in_place(out_m4a);
        return Ok(());
    }

    // Batch temp files live NEXT TO the output (not the OS temp dir): same
    // volume as the destination, and the library dir is always writable.
    // Unique name so concurrent builds can't collide.
    let parent = out_m4a
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let work_dir =
        parent.join(format!(".savi-recap-tmp-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&work_dir).map_err(|e| io_err(&work_dir, e))?;
    let result = assemble_in_batches(
        condensed_audio,
        plan,
        out_m4a,
        batch_size,
        &work_dir,
    );
    let _ = fs::remove_dir_all(&work_dir); // best-effort cleanup on both paths
    result?;
    crate::condense::index_in_place(out_m4a);
    Ok(())
}

fn assemble_in_batches(
    condensed_audio: &Path,
    plan: &[ReelSegment],
    out_m4a: &Path,
    batch_size: usize,
    work_dir: &Path,
) -> Result<(), RecapError> {
    let mut concat_list = String::new();
    for (i, chunk) in plan.chunks(batch_size).enumerate() {
        let part = work_dir.join(format!("batch-{i:04}.m4a"));
        assemble_single_pass(condensed_audio, chunk, &part)?;
        // concat-demuxer line; a single quote in the path is escaped '\''.
        let escaped = part.display().to_string().replace('\'', "'\\''");
        concat_list.push_str(&format!("file '{escaped}'\n"));
    }
    let list_path = work_dir.join("concat.txt");
    fs::write(&list_path, concat_list).map_err(|e| io_err(&list_path, e))?;

    // Re-encode (NOT -c copy): batch boundaries fall anywhere in the
    // clip/silence mix, and AAC priming/padding makes copy-concat brittle.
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
    .args(["-c:a", "aac"])
    // Fragmented like the episode deliverable — a recap is streamed the
    // same way and gains the same cheap seeking. See condense::FRAGMENT_ARGS.
    .args(crate::condense::FRAGMENT_ARGS)
    .arg(out_m4a);
    run_ffmpeg(cmd)
}

/// One ffmpeg invocation: every clip trimmed from the condensed audio's
/// first audio stream, every silence generated, all normalized and
/// concatenated with a re-encode to AAC.
fn assemble_single_pass(
    condensed_audio: &Path,
    segments: &[ReelSegment],
    out_m4a: &Path,
) -> Result<(), RecapError> {
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-y", "-i"])
        .arg(condensed_audio)
        .args([
            "-filter_complex",
            &build_reel_filter(segments),
            "-map",
            "[out]",
            "-c:a",
            "aac",
        ])
        // Also here, not only in the concat: `assemble_audio_batched` returns
        // this pass DIRECTLY when the spans fit one batch, which is the common
        // case. Fragmenting only the concat left most real episodes
        // unfragmented.
        .args(crate::condense::FRAGMENT_ARGS)
        .arg(out_m4a);
    run_ffmpeg(cmd)
}

/// `[0:a]atrim=…,asetpts=…,aformat[s0];
/// anullsrc=…,atrim=…,asetpts=…,aformat[s1];
/// …;[s0][s1]concat=n=K:v=0:a=1[out]`
///
/// `anullsrc` is an infinite source capped with `atrim` (works on every
/// ffmpeg vintage, unlike its `duration` option). A future
/// `ReelSegment::Gloss` renders here as one more normalized input.
pub(super) fn build_reel_filter(segments: &[ReelSegment]) -> String {
    let mut filter = String::new();
    for (i, segment) in segments.iter().enumerate() {
        match segment {
            ReelSegment::Clip { start_ms, end_ms } => {
                filter.push_str(&format!(
                    "[0:a]atrim=start={}:end={},asetpts=PTS-STARTPTS,\
                 {AFORMAT}[s{i}];",
                    format_seconds(*start_ms),
                    format_seconds(*end_ms),
                ))
            }
            ReelSegment::Silence { duration_ms } => filter.push_str(&format!(
                "anullsrc=r=44100:cl=stereo,atrim=end={},\
                 asetpts=PTS-STARTPTS,{AFORMAT}[s{i}];",
                format_seconds(*duration_ms),
            )),
        }
    }
    for i in 0..segments.len() {
        filter.push_str(&format!("[s{i}]"));
    }
    filter.push_str(&format!("concat=n={}:v=0:a=1[out]", segments.len()));
    filter
}

fn run_ffmpeg(mut cmd: Command) -> Result<(), RecapError> {
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            RecapError::FfmpegNotFound
        } else {
            RecapError::FfmpegSpawn(e)
        }
    })?;
    if output.status.success() {
        return Ok(());
    }
    Err(RecapError::Ffmpeg {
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

/// Milliseconds → ffmpeg seconds, e.g. `750` → `"0.750"`.
fn format_seconds(ms: i64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

fn io_err(path: &Path, source: std::io::Error) -> RecapError {
    RecapError::Io {
        path: path.to_path_buf(),
        source,
    }
}

// ── Top level ────────────────────────────────────────────────────────────
