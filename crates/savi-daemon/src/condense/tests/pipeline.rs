use super::*;

#[test]
fn filter_complex_chains_atrim_per_span_into_concat() {
    let spans = [
        Span {
            start_ms: 750,
            end_ms: 3750,
        },
        Span {
            start_ms: 6750,
            end_ms: 8250,
        },
    ];
    assert_eq!(
        build_filter_complex(&spans),
        "[0:a]atrim=start=0.750:end=3.750,asetpts=PTS-STARTPTS[s0];\
         [0:a]atrim=start=6.750:end=8.250,asetpts=PTS-STARTPTS[s1];\
         [s0][s1]concat=n=2:v=0:a=1[out]"
    );
}

/// An empty span list has two very different causes, and the message the
/// user reads must tell them apart. Blaming "no usable cues" when the
/// subtitles were perfect sent a real investigation to the wrong component
/// while the tap had been recording digital silence for days.
#[test]
fn a_silent_capture_is_not_reported_as_a_subtitle_problem() {
    // Coverage was claimed, then wholly eliminated by silence subtraction:
    // audio was recorded, none of it was audible.
    assert!(matches!(
        span_failure(Some(&[(0, 19_631)])),
        CondenseError::NoAudibleAudio
    ));
    // No coverage claimed at all — the subtitle/cue story is the right one.
    assert!(matches!(span_failure(None), CondenseError::NoSpans));
    assert!(matches!(span_failure(Some(&[])), CondenseError::NoSpans));
}

#[test]
fn the_silent_capture_message_names_the_permission_not_the_subtitles() {
    let msg = CondenseError::NoAudibleAudio.to_string();
    assert!(msg.contains("only silence"), "{msg}");
    assert!(msg.contains("Screen & System Audio Recording"), "{msg}");
    assert!(!msg.contains("cues"), "must not blame subtitles: {msg}");
}

#[test]
fn format_seconds_pads_millis() {
    assert_eq!(format_seconds(0), "0.000");
    assert_eq!(format_seconds(750), "0.750");
    assert_eq!(format_seconds(61_005), "61.005");
}

#[test]
fn condense_audio_rejects_empty_spans_before_touching_ffmpeg() {
    let err = condense_audio(Path::new("in.m4a"), &[], Path::new("out.m4a"))
        .unwrap_err();
    assert!(matches!(err, CondenseError::NoSpans), "got: {err:?}");
}

#[test]
fn condense_rejects_episode_ids_with_path_separators() {
    let err = condense(
        Path::new("subs.srt"),
        Path::new("audio.m4a"),
        Path::new("out"),
        "../escape",
        None,
    )
    .unwrap_err();
    assert!(
        matches!(err, CondenseError::InvalidEpisodeId(_)),
        "got: {err:?}"
    );
}

// ── Integration (gated on ffmpeg/ffprobe on PATH) ────────────────────
