use super::*;

#[test]
fn collapse_keeps_only_new_words_from_a_growing_window() {
    // The shape YouTube actually emits: bridge cue, then the window grows.
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "hello world"),
        cue(3000, 3010, "hello world"),
        cue(3010, 5000, "hello world this is next"),
    ]);
    assert_eq!(texts(&collapsed), vec!["hello world", "this is next"]);
}

#[test]
fn collapse_folds_a_window_that_grows_across_three_cues() {
    // No bridge cue between growth steps — the shape the other fixtures
    // never hit, because their sub-MIN_AUTO_CUE_MS exact repeat happened to
    // keep the accumulated window in the comparison slot.
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "hello world"),
        cue(3010, 5000, "hello world this is next"),
        cue(5010, 7000, "hello world this is next indeed"),
    ]);
    assert_eq!(
        texts(&collapsed),
        vec!["hello world", "this is next", "indeed"]
    );
}

#[test]
fn collapse_folds_a_japanese_window_that_grows_across_three_cues() {
    // Japanese ASR grows character-by-character with no bridge cue, so this
    // is the common case rather than the corner one.
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "こんにちは"),
        cue(3008, 5000, "こんにちは元気"),
        cue(5008, 7000, "こんにちは元気ですか"),
    ]);
    assert_eq!(texts(&collapsed), vec!["こんにちは", "元気", "ですか"]);
}

#[test]
fn collapse_drops_exact_repeats_and_extends_the_kept_cue() {
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 2000, "same"),
        cue(2000, 4000, "same"),
    ]);
    assert_eq!(texts(&collapsed), vec!["same"]);
    assert_eq!(
        collapsed[0].end_ms, 4000,
        "the kept cue absorbs the repeat's end"
    );
}

#[test]
fn collapse_drops_a_shrinking_window() {
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "hello world again"),
        cue(3000, 4000, "hello world"),
    ]);
    assert_eq!(texts(&collapsed), vec!["hello world again"]);
}

#[test]
fn collapse_removes_zero_width_bridge_cues() {
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 1005, "blip"),
        cue(2000, 4000, "real line"),
    ]);
    assert_eq!(
        texts(&collapsed),
        vec!["real line"],
        "5ms cue is a bridge, not speech"
    );
}

#[test]
fn collapse_reassigns_contiguous_zero_based_indexes() {
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "one"),
        cue(3000, 3005, "one"),
        cue(4000, 6000, "two"),
        cue(7000, 9000, "three"),
    ]);
    assert_eq!(
        collapsed.iter().map(|l| l.index).collect::<Vec<_>>(),
        vec![0, 1, 2]
    );
}

#[test]
fn collapse_respects_word_boundaries() {
    // "cat" must not be treated as a prefix of "catalogue" — that would
    // silently rewrite the line to "alogue".
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "cat"),
        cue(3000, 5000, "catalogue"),
    ]);
    assert_eq!(texts(&collapsed), vec!["cat", "catalogue"]);
}

#[test]
fn collapse_handles_japanese_windows_without_spaces() {
    // Japanese ASR has no word boundaries to find, so a character-level
    // extension is the growing window.
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 3000, "こんにちは"),
        cue(3000, 3008, "こんにちは"),
        cue(3008, 5000, "こんにちは元気ですか"),
    ]);
    assert_eq!(texts(&collapsed), vec!["こんにちは", "元気ですか"]);
}

#[test]
fn collapse_keeps_genuinely_repeated_dialogue_that_is_not_adjacent() {
    // "Hello" … something else … "Hello" must survive as two exposures.
    let collapsed = collapse_rolling_captions(&[
        cue(1000, 2000, "hello"),
        cue(3000, 4000, "is anyone there"),
        cue(5000, 6000, "hello"),
    ]);
    assert_eq!(texts(&collapsed), vec!["hello", "is anyone there", "hello"]);
}

#[test]
fn collapse_of_an_empty_or_blank_list_is_empty() {
    assert!(collapse_rolling_captions(&[]).is_empty());
    let blank = [cue(1000, 2000, "   ")];
    assert!(collapse_rolling_captions(&blank).is_empty());
}

#[test]
fn collapse_is_idempotent() {
    let once = collapse_rolling_captions(&[
        cue(1000, 3000, "hello world"),
        cue(3000, 3010, "hello world"),
        cue(3010, 5000, "hello world this is next"),
    ]);
    let twice = collapse_rolling_captions(&once);
    assert_eq!(
        once, twice,
        "collapsing already-collapsed cues must change nothing"
    );
}

// ── Trust tier ───────────────────────────────────────────────────────

#[test]
fn caption_trust_serializes_as_the_documented_strings() {
    for (trust, expected) in [
        (CaptionTrust::Human, "human"),
        (CaptionTrust::Auto, "auto"),
        (CaptionTrust::AutoTranslated, "autoTranslated"),
    ] {
        assert_eq!(
            serde_json::to_string(&trust).unwrap(),
            format!("\"{expected}\"")
        );
        assert_eq!(trust.as_str(), expected);
        let back: CaptionTrust =
            serde_json::from_str(&format!("\"{expected}\"")).unwrap();
        assert_eq!(back, trust);
    }
}

#[test]
fn download_refuses_a_translated_track_before_spawning_yt_dlp() {
    let track = TrackChoice {
        lang_tag: "ja".into(),
        trust: CaptionTrust::AutoTranslated,
    };
    let err =
        download("dQw4w9WgXcQ", &track, Path::new("/nonexistent-savi-test"))
            .unwrap_err();
    assert!(
        matches!(err, YoutubeError::TranslatedRefused { .. }),
        "got: {err:?}"
    );
}

// ── SRT writing / normalization ──────────────────────────────────────

#[test]
fn srt_timestamps_are_zero_padded_with_comma_decimals() {
    assert_eq!(srt_timestamp(0), "00:00:00,000");
    assert_eq!(srt_timestamp(1005), "00:00:01,005");
    assert_eq!(srt_timestamp(3_661_005), "01:01:01,005");
    assert_eq!(
        srt_timestamp(-5),
        "00:00:00,000",
        "negatives clamp, never underflow"
    );
}

#[test]
fn written_srt_round_trips_through_the_condense_parser() {
    let lines = vec![
        cue(1000, 2500, "こんにちは"),
        cue(5250, 6000, "¿Qué tal?"),
        cue(3_600_000, 3_601_000, "an hour in"),
    ];
    let reparsed =
        crate::condense::parse_subtitles(&write_srt(&lines)).unwrap();
    assert_eq!(reparsed.len(), 3);
    for (original, back) in lines.iter().zip(&reparsed) {
        assert_eq!(back.start_ms, original.start_ms);
        assert_eq!(back.end_ms, original.end_ms);
        assert_eq!(back.text, original.text);
    }
}

#[test]
fn normalize_passes_human_tracks_through_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("x.ja.vtt");
    std::fs::write(&path, "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n")
        .unwrap();

    let (used, removed) =
        normalize_subtitles(&path, CaptionTrust::Human).unwrap();
    assert_eq!(used, path, "human captions are used as downloaded");
    assert_eq!(removed, 0);
    assert!(
        !dir.path().join("x.ja.collapsed.srt").exists(),
        "nothing rewritten"
    );
}

#[test]
fn normalize_collapses_auto_tracks_into_a_sibling_srt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("x.ja.vtt");
    // The rolling-window shape, with a 10ms bridge cue in the middle.
    std::fs::write(
        &path,
        "WEBVTT\n\n\
         00:00:01.000 --> 00:00:03.000\nhello world\n\n\
         00:00:03.000 --> 00:00:03.010\nhello world\n\n\
         00:00:03.010 --> 00:00:05.000\nhello world this is next\n",
    )
    .unwrap();

    let (used, removed) =
        normalize_subtitles(&path, CaptionTrust::Auto).unwrap();
    assert_eq!(used, dir.path().join("x.ja.collapsed.srt"));
    assert_eq!(removed, 1, "3 raw cues collapse to 2");
    assert!(path.exists(), "the raw download is kept alongside");

    let collapsed = crate::condense::parse_subtitles(
        &std::fs::read_to_string(&used).unwrap(),
    )
    .unwrap();
    assert_eq!(texts(&collapsed), vec!["hello world", "this is next"]);
}

#[test]
fn normalize_reports_a_missing_file_rather_than_panicking() {
    let err =
        normalize_subtitles(Path::new("/no/such/subs.vtt"), CaptionTrust::Auto)
            .unwrap_err();
    assert!(matches!(err, YoutubeError::Io { .. }), "got: {err:?}");
}

// ── Output discovery ─────────────────────────────────────────────────

#[test]
fn find_output_matches_by_prefix_and_extension() {
    let dir = tempfile::tempdir().unwrap();
    let id = "abc12345678";
    for name in [
        "abc12345678.m4a",
        "abc12345678.ja.vtt",
        "abc12345678.webm",
        "other.m4a",
    ] {
        std::fs::write(dir.path().join(name), b"x").unwrap();
    }
    assert_eq!(
        find_output(dir.path(), id, &["m4a"]).unwrap(),
        dir.path().join("abc12345678.m4a")
    );
    assert_eq!(
        find_output(dir.path(), id, &["vtt", "srt"]).unwrap(),
        dir.path().join("abc12345678.ja.vtt")
    );
    assert_eq!(find_output(dir.path(), id, &["mp3"]), None);
}
