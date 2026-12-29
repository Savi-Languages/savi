use super::*;

#[test]
fn sidecar_remaps_lines_into_the_condensed_timeline() {
    let (lines, spans) = sidecar_fixture();
    let sc =
        build_sidecar(&lines, &spans, None, SidecarMeta::default()).unwrap();

    assert_eq!(
        sc.spans,
        vec![
            SidecarSpan {
                source_start_ms: 750,
                source_end_ms: 3750,
                condensed_start_ms: 0
            },
            SidecarSpan {
                source_start_ms: 6750,
                source_end_ms: 8250,
                condensed_start_ms: 3000
            },
        ]
    );
    assert_eq!(
        sc.lines,
        vec![
            // First line of span 0: padded start == span start → condensed
            // 0.
            SidecarLine {
                index: 0,
                text: "line 0".into(),
                start_ms: 0,
                end_ms: 1500,
                source_start_ms: 1000
            },
            // Second line INSIDE the same merged span.
            SidecarLine {
                index: 1,
                text: "line 1".into(),
                start_ms: 1500,
                end_ms: 3000,
                source_start_ms: 2500
            },
            // First line of span 1 starts where span 0's audio ended.
            SidecarLine {
                index: 2,
                text: "line 2".into(),
                start_ms: 3000,
                end_ms: 4500,
                source_start_ms: 7000
            },
        ]
    );
}

#[test]
fn sidecar_serializes_camel_case_and_round_trips() {
    let (lines, spans) = sidecar_fixture();
    let meta = SidecarMeta {
        title: Some("ep1".into()),
        source: Some("tone.m4a".into()),
        lang: Some("es".into()),
        caption_trust: Some("human".into()),
    };
    let sc = build_sidecar(&lines, &spans, None, meta).unwrap();

    let json = serde_json::to_string(&sc).unwrap();
    assert!(json.contains("\"condensedStartMs\":0"), "json was: {json}");
    assert!(json.contains("\"sourceStartMs\":1000"), "json was: {json}");
    assert!(json.contains("\"startMs\":"), "json was: {json}");
    assert!(json.contains("\"title\":\"ep1\""), "json was: {json}");
    assert!(
        json.contains("\"captionTrust\":\"human\""),
        "json was: {json}"
    );

    let back: Sidecar = serde_json::from_str(&json).unwrap();
    assert_eq!(back, sc);
}

#[test]
fn sidecar_without_caption_trust_reads_back_and_omits_the_field() {
    // Every sidecar written before captionTrust existed must still load,
    // and an unknown-provenance episode must not gain a null field.
    let (lines, spans) = sidecar_fixture();
    let sc =
        build_sidecar(&lines, &spans, None, SidecarMeta::default()).unwrap();
    let json = serde_json::to_string(&sc).unwrap();
    assert!(
        !json.contains("captionTrust"),
        "absent trust must be skipped: {json}"
    );

    let legacy = concat!(
        r#"{"title":"old","source":null,"lang":"ja","spans":[],"lines":["#,
        r#"]}"#,
    );
    let back: Sidecar = serde_json::from_str(legacy).unwrap();
    assert_eq!(back.caption_trust, None);
    assert_eq!(back.title.as_deref(), Some("old"));
}

#[test]
fn the_clamped_builder_carries_metadata_exactly_like_the_strict_one() {
    // build_sidecar_clamped is the full-audio sibling of build_sidecar, and
    // the two constructors drift silently: a field added to SidecarMeta for
    // one of them compiles fine while the other quietly drops it, so a
    // full-audio episode loses provenance with nothing failing. That is
    // precisely how captionTrust went missing when YouTube ingest landed.
    let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
    let lines = vec![sub(0, 20_000, 21_000)];
    let meta = SidecarMeta {
        title: Some("ep1".into()),
        source: Some("tone.m4a".into()),
        lang: Some("es".into()),
        caption_trust: Some("human".into()),
    };
    let sc = build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();

    assert_eq!(sc.caption_trust.as_deref(), Some("human"));
    assert_eq!(sc.title.as_deref(), Some("ep1"));
    assert_eq!(sc.source.as_deref(), Some("tone.m4a"));
    assert_eq!(sc.lang.as_deref(), Some("es"));
}

#[test]
fn sidecar_rejects_lines_outside_the_given_spans() {
    let lines = vec![sub(0, 1000, 2000)];
    let err =
        build_sidecar(&lines, &[], None, SidecarMeta::default()).unwrap_err();
    assert!(
        matches!(err, CondenseError::LineOutsideSpans { index: 0 }),
        "got: {err:?}"
    );
}

// ── ffmpeg command construction (no ffmpeg needed) ───────────────────
