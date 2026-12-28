//! Recap reel: a generated audio outro for a condensed episode.
//!
//! Milestone-3 "magic" (docs/learning/immersion-loop-design.md): after passive
//! listening, a short (~2-minute) reel replays each word-box word's best
//! line straight from the condensed audio — the line ×2 with a breath
//! between repeats and a longer pause between words — so the day's hard
//! words get one more spaced, in-context pass while the episode is warm.
//!
//! Two halves, split like `condense.rs`:
//! 1. [`plan_reel`] — PURE: sidecar lines + chosen words → a [`ReelSegment`]
//!    sequence on the CONDENSED timeline (clip times come straight from
//!    [`crate::condense::SidecarLine`] windows). Exhaustively unit-tested.
//! 2. [`build_reel`] — ffmpeg assembly: `atrim` per clip out of the
//!    condensed `.m4a`, `anullsrc` per silence, every segment normalized to
//!    one sample format/rate/layout, then concat with a re-encode to AAC.
//!
//! ── TTS gloss insertion point (provider undecided) ──────────────────────
//! The design calls for "line audio ×2 + a one-line TTS gloss" per word.
//! TTS is deliberately absent from this milestone. When a provider lands:
//! - add a `ReelSegment::Gloss { lemma: String }` variant; the planner emits
//!   it after the line repeats, before the word gap (the exact spot is
//!   marked `GLOSS INSERTION POINT` inside [`plan_reel`]);
//! - [`build_reel`] renders each gloss to a temp audio file and feeds it to
//!   the same aformat → concat graph as one more input.
//!
//! The planner stays pure either way; only `build_reel` touches a provider.

use std::fs;
use std::path::{Path, PathBuf};
// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

use crate::condense::{probe_duration_ms, Sidecar};

/// How many times each word's line plays in the reel.
pub const DEFAULT_REPEAT: u32 = 2;

/// Silence between repeats of the same line — a breath, not a pause.
pub const REPEAT_GAP_MS: i64 = 400;

/// Silence between word blocks — long enough to reset attention.
pub const WORD_GAP_MS: i64 = 900;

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

/// One word the caller chose for the reel, pinned to its best subtitle line
/// (`line_index` is the sidecar line's `index` field — the subtitle index,
/// not a positional offset).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapWord {
    pub lemma: String,
    pub line_index: usize,
}

/// One planned slice of the reel. `Clip` times are CONDENSED-timeline
/// milliseconds, straight from the sidecar's line windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReelSegment {
    Clip { start_ms: i64, end_ms: i64 },
    Silence { duration_ms: i64 },
}

impl ReelSegment {
    pub fn duration_ms(&self) -> i64 {
        match self {
            ReelSegment::Clip { start_ms, end_ms } => end_ms - start_ms,
            ReelSegment::Silence { duration_ms } => *duration_ms,
        }
    }
}

/// What [`plan_reel`] produced: the segment sequence plus an account of
/// which words made it in (reel order) and which were skipped because their
/// line isn't in the sidecar (or has an empty window).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReelPlan {
    pub segments: Vec<ReelSegment>,
    /// Words included, in reel order.
    pub words: Vec<RecapWord>,
    /// Words skipped: `line_index` not found in the sidecar, or the line's
    /// window is empty (`end_ms <= start_ms`). Reported, never silently lost.
    pub missing: Vec<RecapWord>,
}

impl ReelPlan {
    /// Exact duration the assembled reel should have.
    pub fn total_duration_ms(&self) -> i64 {
        self.segments.iter().map(ReelSegment::duration_ms).sum()
    }
}

/// PURE planner: for each word (in caller order), the word's line repeated
/// `repeat` times with `gap_ms` silence between repeats, and `word_gap_ms`
/// silence between word blocks — never after the last one.
///
/// - `repeat == 0` is clamped to 1 (a word with zero plays is not a word in
///   the reel; the caller picked it deliberately).
/// - Non-positive gaps emit no silence segment at all.
/// - Words whose line can't be resolved are skipped and reported via
///   [`ReelPlan::missing`].
pub fn plan_reel(
    sidecar: &Sidecar,
    words: &[RecapWord],
    repeat: u32,
    gap_ms: i64,
    word_gap_ms: i64,
) -> ReelPlan {
    let repeat = repeat.max(1);
    let mut plan = ReelPlan::default();

    for word in words {
        let line = sidecar.lines.iter().find(|l| l.index == word.line_index);
        let Some(line) = line.filter(|l| l.end_ms > l.start_ms) else {
            plan.missing.push(word.clone());
            continue;
        };

        // Word gap goes BEFORE every block but the first — equivalent to
        // "after each block except the last", and immune to later skips.
        if !plan.words.is_empty() && word_gap_ms > 0 {
            plan.segments.push(ReelSegment::Silence {
                duration_ms: word_gap_ms,
            });
        }
        for i in 0..repeat {
            if i > 0 && gap_ms > 0 {
                plan.segments.push(ReelSegment::Silence {
                    duration_ms: gap_ms,
                });
            }
            plan.segments.push(ReelSegment::Clip {
                start_ms: line.start_ms,
                end_ms: line.end_ms,
            });
        }
        // ── GLOSS INSERTION POINT ────────────────────────────────────────
        // When TTS lands, the word's one-line gloss segment is emitted HERE:
        // after the repeats, before the next word's gap. Per-word structure
        // becomes: line ×repeat (gap_ms between) → gap_ms → gloss.
        plan.words.push(word.clone());
    }
    plan
}

// ── Errors ───────────────────────────────────────────────────────────────

#[derive(Debug, thiserror::Error)]
pub enum RecapError {
    #[error("failed to read/write {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error(
        "invalid episode id {0:?}: must be a plain file stem (no path \
         separators)"
    )]
    InvalidEpisodeId(String),
    #[error(
        "condensed audio not found at {0}. Ingest the episode before \
         building a recap"
    )]
    AudioNotFound(PathBuf),
    #[error("empty reel plan: nothing to assemble")]
    EmptyPlan,
    #[error("reel segment {index} has a non-positive duration: {segment:?}")]
    InvalidSegment { index: usize, segment: ReelSegment },
    #[error(
        "ffmpeg not found on PATH. Install it (e.g. `brew install ffmpeg`)"
    )]
    FfmpegNotFound,
    #[error("failed to launch ffmpeg: {0}")]
    FfmpegSpawn(#[source] std::io::Error),
    #[error("ffmpeg exited with status {status}: {stderr}")]
    Ffmpeg { status: i32, stderr: String },
}

// ── ffmpeg assembly ──────────────────────────────────────────────────────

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

fn build_reel_batched(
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
fn build_reel_filter(segments: &[ReelSegment]) -> String {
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

/// What [`recap_for_episode`] produced.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapOutput {
    pub audio_path: PathBuf,
    /// Lemmas in reel order, one block each.
    pub words: Vec<String>,
    /// Requested words skipped because their line isn't in the sidecar.
    pub missing: Vec<RecapWord>,
    pub planned_duration_ms: i64,
    /// ffprobe of the written file; `None` when ffprobe is unavailable.
    pub actual_duration_ms: Option<i64>,
}

/// Convenience for the daemon: plan + build a reel for an episode that
/// already lives in `library_dir` (`<id>.m4a` + sidecar pair produced by
/// `condense`), writing `<id>.recap.m4a` next to it. Uses the default
/// [`REPEAT_GAP_MS`] / [`WORD_GAP_MS`] cadence.
pub fn recap_for_episode(
    library_dir: &Path,
    episode_id: &str,
    sidecar: &Sidecar,
    words: &[RecapWord],
    repeat: u32,
) -> Result<RecapOutput, RecapError> {
    if episode_id.is_empty()
        || episode_id.contains(['/', '\\'])
        || episode_id == "."
        || episode_id == ".."
    {
        return Err(RecapError::InvalidEpisodeId(episode_id.to_string()));
    }
    let condensed = library_dir.join(format!("{episode_id}.m4a"));
    if !condensed.is_file() {
        return Err(RecapError::AudioNotFound(condensed));
    }

    let plan = plan_reel(sidecar, words, repeat, REPEAT_GAP_MS, WORD_GAP_MS);
    if plan.segments.is_empty() {
        return Err(RecapError::EmptyPlan);
    }
    let out = library_dir.join(format!("{episode_id}.recap.m4a"));
    build_reel(&condensed, &plan.segments, &out)?;

    Ok(RecapOutput {
        planned_duration_ms: plan.total_duration_ms(),
        actual_duration_ms: probe_duration_ms(&out),
        audio_path: out,
        words: plan.words.into_iter().map(|w| w.lemma).collect(),
        missing: plan.missing,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::condense::{self, SidecarLine};
    use std::fs;
    use std::path::{Path, PathBuf};

    fn sidecar_with_lines(lines: &[(usize, i64, i64)]) -> Sidecar {
        Sidecar {
            title: Some("ep".into()),
            source: None,
            lang: Some("xx".into()),
            show: None,
            show_id: None,
            caption_trust: None,
            spans: vec![],
            lines: lines
                .iter()
                .map(|&(index, start_ms, end_ms)| SidecarLine {
                    index,
                    text: format!("line {index}"),
                    start_ms,
                    end_ms,
                    source_start_ms: start_ms,
                })
                .collect(),
        }
    }

    fn word(lemma: &str, line_index: usize) -> RecapWord {
        RecapWord {
            lemma: lemma.into(),
            line_index,
        }
    }

    fn clip(start_ms: i64, end_ms: i64) -> ReelSegment {
        ReelSegment::Clip { start_ms, end_ms }
    }

    fn silence(duration_ms: i64) -> ReelSegment {
        ReelSegment::Silence { duration_ms }
    }

    // ── Planner (pure) ───────────────────────────────────────────────────

    #[test]
    fn empty_words_yield_an_empty_plan() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1500)]);
        let plan = plan_reel(&sidecar, &[], 2, 400, 900);
        assert_eq!(plan, ReelPlan::default());
        assert_eq!(plan.total_duration_ms(), 0);
    }

    #[test]
    fn single_word_repeats_with_gaps_between_and_no_trailing_silence() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1500)]);
        let plan = plan_reel(&sidecar, &[word("a", 0)], 2, 400, 900);

        assert_eq!(
            plan.segments,
            vec![clip(0, 1500), silence(400), clip(0, 1500)]
        );
        assert_eq!(plan.words, vec![word("a", 0)]);
        assert_eq!(plan.missing, vec![]);
    }

    #[test]
    fn repeat_three_interleaves_two_repeat_gaps() {
        let sidecar = sidecar_with_lines(&[(0, 100, 600)]);
        let plan = plan_reel(&sidecar, &[word("a", 0)], 3, 250, 900);

        assert_eq!(
            plan.segments,
            vec![
                clip(100, 600),
                silence(250),
                clip(100, 600),
                silence(250),
                clip(100, 600)
            ]
        );
    }

    #[test]
    fn words_are_separated_by_word_gaps_in_caller_order() {
        // Caller order (b before a) wins, not sidecar order; clip times come
        // straight from the CONDENSED-timeline line windows.
        let sidecar = sidecar_with_lines(&[(0, 0, 1500), (2, 3000, 4500)]);
        let plan =
            plan_reel(&sidecar, &[word("b", 2), word("a", 0)], 2, 400, 900);

        assert_eq!(
            plan.segments,
            vec![
                clip(3000, 4500),
                silence(400),
                clip(3000, 4500),
                silence(900),
                clip(0, 1500),
                silence(400),
                clip(0, 1500),
            ]
        );
        assert_eq!(plan.words, vec![word("b", 2), word("a", 0)]);
        // 4 clips × 1500 + 2 repeat gaps × 400 + 1 word gap × 900.
        assert_eq!(plan.total_duration_ms(), 7700);
    }

    #[test]
    fn missing_lines_are_skipped_and_reported_without_doubling_gaps() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1500), (2, 3000, 4500)]);
        let plan = plan_reel(
            &sidecar,
            &[word("a", 0), word("ghost", 7), word("b", 2)],
            1,
            400,
            900,
        );

        // ghost is skipped: exactly ONE word gap between a and b.
        assert_eq!(
            plan.segments,
            vec![clip(0, 1500), silence(900), clip(3000, 4500)]
        );
        assert_eq!(plan.words, vec![word("a", 0), word("b", 2)]);
        assert_eq!(plan.missing, vec![word("ghost", 7)]);
    }

    #[test]
    fn degenerate_empty_line_window_counts_as_missing() {
        let sidecar = sidecar_with_lines(&[(0, 1000, 1000)]);
        let plan = plan_reel(&sidecar, &[word("a", 0)], 2, 400, 900);

        assert_eq!(plan.segments, vec![]);
        assert_eq!(plan.words, vec![]);
        assert_eq!(plan.missing, vec![word("a", 0)]);
    }

    #[test]
    fn repeat_zero_is_clamped_to_one_play() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1500)]);
        let plan = plan_reel(&sidecar, &[word("a", 0)], 0, 400, 900);
        assert_eq!(plan.segments, vec![clip(0, 1500)]);
    }

    #[test]
    fn non_positive_gaps_emit_no_silence_segments() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1000), (1, 2000, 3000)]);
        let plan = plan_reel(&sidecar, &[word("a", 0), word("b", 1)], 2, 0, -5);

        assert_eq!(
            plan.segments,
            vec![
                clip(0, 1000),
                clip(0, 1000),
                clip(2000, 3000),
                clip(2000, 3000)
            ]
        );
    }

    // ── ffmpeg command construction (no ffmpeg needed) ───────────────────

    #[test]
    fn reel_filter_interleaves_atrim_clips_and_anullsrc_silences() {
        let segments = [clip(750, 2250), silence(400)];
        assert_eq!(
            build_reel_filter(&segments),
            "[0:a]atrim=start=0.750:end=2.250,asetpts=PTS-STARTPTS,\
             aformat=sample_fmts=fltp:sample_rates=44100:\
             channel_layouts=stereo[s0];\
             anullsrc=r=44100:cl=stereo,atrim=end=0.400,asetpts=PTS-STARTPTS,\
             aformat=sample_fmts=fltp:sample_rates=44100:\
             channel_layouts=stereo[s1];\
             [s0][s1]concat=n=2:v=0:a=1[out]"
        );
    }

    #[test]
    fn build_reel_rejects_empty_plans_before_touching_ffmpeg() {
        let err = build_reel(Path::new("in.m4a"), &[], Path::new("out.m4a"))
            .unwrap_err();
        assert!(matches!(err, RecapError::EmptyPlan), "got: {err:?}");
    }

    #[test]
    fn build_reel_rejects_non_positive_segment_durations() {
        let err = build_reel(
            Path::new("in.m4a"),
            &[clip(500, 500)],
            Path::new("out.m4a"),
        )
        .unwrap_err();
        assert!(
            matches!(err, RecapError::InvalidSegment { index: 0, .. }),
            "got: {err:?}"
        );

        let err = build_reel(
            Path::new("in.m4a"),
            &[clip(0, 100), silence(0)],
            Path::new("o.m4a"),
        )
        .unwrap_err();
        assert!(
            matches!(err, RecapError::InvalidSegment { index: 1, .. }),
            "got: {err:?}"
        );
    }

    #[test]
    fn recap_for_episode_rejects_episode_ids_with_path_separators() {
        let sidecar = sidecar_with_lines(&[(0, 0, 1500)]);
        let err = recap_for_episode(
            Path::new("lib"),
            "../escape",
            &sidecar,
            &[word("a", 0)],
            2,
        )
        .unwrap_err();
        assert!(
            matches!(err, RecapError::InvalidEpisodeId(_)),
            "got: {err:?}"
        );
    }

    #[test]
    fn recap_for_episode_requires_the_condensed_audio() {
        let dir = test_scratch_dir("no-audio");
        let sidecar = sidecar_with_lines(&[(0, 0, 1500)]);
        let err = recap_for_episode(&dir, "ep1", &sidecar, &[word("a", 0)], 2)
            .unwrap_err();
        assert!(matches!(err, RecapError::AudioNotFound(_)), "got: {err:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    // ── Integration (gated on ffmpeg/ffprobe on PATH) ────────────────────

    fn tool_on_path(tool: &str) -> bool {
        crate::proc::tool(tool)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    /// Scratch space under the workspace target dir (kept inside the repo so
    /// sandboxed test runs never write outside it). Unique per test.
    fn test_scratch_dir(tag: &str) -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/recap-test-scratch")
            .join(format!("{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Generate a `secs`-long 440 Hz test tone with ffmpeg.
    fn gen_tone(dir: &Path, secs: u32) -> PathBuf {
        let path = dir.join("tone.m4a");
        let output = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-f", "lavfi", "-i"])
            .arg(format!("sine=frequency=440:duration={secs}"))
            .args(["-c:a", "aac"])
            .arg(&path)
            .output()
            .expect("spawn ffmpeg for test tone");
        assert!(
            output.status.success(),
            "tone generation failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        path
    }

    /// Condense a synthetic episode into `dir/library` (tone + tiny SRT — the
    /// same fixture condense.rs's own integration test uses), returning the
    /// library dir and the parsed sidecar. Condensed line windows: 0 → [0,
    /// 1500], 1 → [1500, 3000], 2 → [3000, 4500].
    fn synthetic_condensed_episode(dir: &Path) -> (PathBuf, Sidecar) {
        let tone = gen_tone(dir, 10);
        let srt_path = dir.join("ep.srt");
        fs::write(
            &srt_path,
            "1\n00:00:01,000 --> 00:00:02,000\nHola mundo.\n\n\
             2\n00:00:02,500 --> 00:00:03,500\n¿Cómo estás?\n\n\
             3\n00:00:07,000 --> 00:00:08,000\nMuy bien.\n",
        )
        .unwrap();
        let library = dir.join("library");
        let out = condense::condense(&srt_path, &tone, &library, "ep1", None)
            .unwrap();
        let sidecar: Sidecar = serde_json::from_str(
            &fs::read_to_string(&out.sidecar_path).unwrap(),
        )
        .unwrap();
        (library, sidecar)
    }

    #[test]
    fn end_to_end_recap_matches_planned_duration() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping end_to_end_recap_matches_planned_duration: \
                 ffmpeg not on PATH"
            );
            return;
        }
        let dir = test_scratch_dir("e2e");
        let (library, sidecar) = synthetic_condensed_episode(&dir);

        // 2 words × 2 repeats: lines 0 and 2 (1500 ms each on the condensed
        // timeline) → 1500+400+1500 + 900 + 1500+400+1500 = 7700 ms.
        let words = [word("hola", 0), word("bien", 2)];
        let out =
            recap_for_episode(&library, "ep1", &sidecar, &words, 2).unwrap();

        assert_eq!(out.audio_path, library.join("ep1.recap.m4a"));
        assert!(out.audio_path.is_file(), "recap m4a must exist");
        assert_eq!(out.words, vec!["hola".to_string(), "bien".to_string()]);
        assert_eq!(out.missing, vec![]);
        assert_eq!(out.planned_duration_ms, 7700);
        // Streamed like an episode, so indexed like one (FRAGMENT_ARGS).
        assert!(crate::condense::is_indexed_fragmented_mp4(
            &fs::read(&out.audio_path).unwrap()
        ));

        let actual = out
            .actual_duration_ms
            .expect("ffprobe present → actual duration");
        assert!(
            (actual - out.planned_duration_ms).abs() <= 400,
            "actual {actual} ms vs planned {} ms",
            out.planned_duration_ms
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn batched_reel_assembly_stitches_chunks_with_the_concat_demuxer() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            // The test's own name, so the printed reason identifies which
            // test skipped. The 80-column sweep shortened this string and
            // left it naming a test that does not exist.
            eprintln!(
                "skipping {}: ffmpeg not on PATH",
                "batched_reel_assembly_stitches_chunks_with_the_concat_demuxer"
            );
            return;
        }
        let dir = test_scratch_dir("batched");
        let (library, _sidecar) = synthetic_condensed_episode(&dir);
        let condensed = library.join("ep1.m4a");

        // 7 segments with batch_size 3 → 3 batch files + demuxer stitch,
        // with batch boundaries landing on both clips and silences.
        let plan = [
            clip(0, 1000),
            silence(200),
            clip(1000, 2000),
            silence(200),
            clip(2000, 3000),
            silence(200),
            clip(3000, 4000),
        ];
        let out = dir.join("reel.m4a");
        build_reel_batched(&condensed, &plan, &out, 3).unwrap();
        // The concat stitch is the pass that writes the final file.
        assert!(crate::condense::is_indexed_fragmented_mp4(
            &fs::read(&out).unwrap()
        ));

        let actual = probe_duration_ms(&out).expect("probe batched reel");
        assert!(
            (actual - 4600).abs() <= 400,
            "batched reel duration was {actual} ms"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
