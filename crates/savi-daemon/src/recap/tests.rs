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
    let plan = plan_reel(&sidecar, &[word("b", 2), word("a", 0)], 2, 400, 900);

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
    let err =
        build_reel(Path::new("in.m4a"), &[], Path::new("out.m4a")).unwrap_err();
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
    let out =
        condense::condense(&srt_path, &tone, &library, "ep1", None).unwrap();
    let sidecar: Sidecar =
        serde_json::from_str(&fs::read_to_string(&out.sidecar_path).unwrap())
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
    let out = recap_for_episode(&library, "ep1", &sidecar, &words, 2).unwrap();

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
