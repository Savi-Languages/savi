use super::*;

#[test]
fn parses_srt_with_crlf_comma_decimals_and_multiline_cues() {
    let srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nHola\r\nmundo\r\n\r\n\
               2\r\n00:00:05,250 --> 00:00:06,000\r\n¿Qué tal?\r\n";
    let lines = parse_subtitles(srt).unwrap();
    assert_eq!(
        lines,
        vec![
            SubtitleLine {
                index: 0,
                start_ms: 1000,
                end_ms: 2500,
                text: "Hola mundo".into()
            },
            SubtitleLine {
                index: 1,
                start_ms: 5250,
                end_ms: 6000,
                text: "¿Qué tal?".into()
            },
        ]
    );
}

#[test]
fn parses_srt_with_bom_and_missing_indexes() {
    let srt = "\u{feff}00:00:01,000 --> 00:00:02,000\nUno\n\n\
               00:00:03,000 --> 00:00:04,000\nDos\n";
    let lines = parse_subtitles(srt).unwrap();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].text, "Uno");
    assert_eq!(lines[0].index, 0);
    assert_eq!(lines[1].text, "Dos");
    assert_eq!(lines[1].index, 1);
}

#[test]
fn parses_vtt_header_notes_styles_ids_and_hour_optional_timestamps() {
    let vtt = "WEBVTT\nKind: captions\nLanguage: es\n\n\
               NOTE\nA comment block\nstill the comment\n\n\
               STYLE\n::cue { color: yellow }\n\n\
               intro\n00:01.000 --> 00:04.500 align:start position:10%\
               \nPrimera línea\n\n\
               00:01:00.000 --> 00:01:02.000\nSegunda\n";
    let lines = parse_subtitles(vtt).unwrap();
    assert_eq!(
        lines,
        vec![
            SubtitleLine {
                index: 0,
                start_ms: 1000,
                end_ms: 4500,
                text: "Primera línea".into()
            },
            SubtitleLine {
                index: 1,
                start_ms: 60_000,
                end_ms: 62_000,
                text: "Segunda".into()
            },
        ]
    );
}

#[test]
fn strips_inline_tags_and_drops_cues_left_empty() {
    let srt = "1\n00:00:01,000 --> 00:00:02,000\
               \n{\\an8}<i>Señor</i>  <b>López</b>\n\n\
               2\n00:00:03,000 --> 00:00:04,000\
               \n<c.yellow>¡<00:00:03.500>Vamos!</c>\n\n\
               3\n00:00:05,000 --> 00:00:06,000\n<i></i>\n";
    let lines = parse_subtitles(srt).unwrap();
    assert_eq!(lines.len(), 2, "the tags-only cue must be dropped");
    assert_eq!(lines[0].text, "Señor López");
    assert_eq!(lines[1].text, "¡Vamos!");
}

#[test]
fn sorts_out_of_order_cues_and_reassigns_indexes() {
    let srt = "2\n00:00:05,000 --> 00:00:06,000\nLater\n\n\
               1\n00:00:01,000 --> 00:00:02,000\nEarlier\n";
    let lines = parse_subtitles(srt).unwrap();
    assert_eq!(lines[0].text, "Earlier");
    assert_eq!(lines[0].index, 0);
    assert_eq!(lines[1].text, "Later");
    assert_eq!(lines[1].index, 1);
}

#[test]
fn rejects_malformed_timestamps_loudly() {
    let srt = "1\n00:00:oops,000 --> 00:00:02,000\nBad\n";
    let err = parse_subtitles(srt).unwrap_err();
    assert!(matches!(err, SubtitleError::Parse(_)), "got: {err:?}");
}

// ── TTML / DFXP (Netflix .xml) ───────────────────────────────────────

/// Verbatim shape of a Netflix `es[cc].xml` sidecar: tick timing against
/// `ttp:tickRate`, styled spans, `<br/>` line breaks.
const NETFLIX_TTML: &str = concat!(
    r#"<?xml version="1.0" encoding="utf-8"?>"#,
    "\n",
    r#"<tt xmlns="http://www.w3.org/ns/ttml" "#,
    r#"xmlns:ttp="http://www.w3.org/ns/ttml#parameter" "#,
    r#"ttp:tickRate="10000000" ttp:timeBase="media" xml:lang="es">"#,
    "\n",
    r#"<head>"#,
    "\n",
    r#"<metadata nttm:movieID="80220473"/>"#,
    "\n",
    r#"<styling><style xml:id="style1" tts:color="white"/></styling>"#,
    "\n",
    r#"</head>"#,
    "\n",
    r#"<body><div>"#,
    "\n",
    r#"<p xml:id="subtitle1" begin="66050000t" end="90450000t" "#,
    r#"region="region0"><span style="style1">Entonces ya somos "#,
    r#"amigas.</span></p>"#,
    "\n",
    r#"<p xml:id="subtitle3" begin="109250000t" end="138450000t" "#,
    r#"region="region0"><span style="style1">Es buenísimo porque me di "#,
    r#"cuenta</span><br/><span style="style1">de que sos importante "#,
    r#"para Go!,</span></p>"#,
    "\n",
    r#"</div></body>"#,
    "\n",
    r#"</tt>"#,
    "\n",
);

#[test]
fn parses_netflix_tick_timed_ttml() {
    let lines = parse_subtitles(NETFLIX_TTML).unwrap();
    assert_eq!(lines.len(), 2, "got: {lines:?}");
    // 66050000 ticks ÷ 10_000_000 ticks/s = 6.605s.
    assert_eq!(lines[0].start_ms, 6605);
    assert_eq!(lines[0].end_ms, 9045);
    assert_eq!(lines[0].text, "Entonces ya somos amigas.");
    assert_eq!(lines[0].index, 0);
}

#[test]
fn ttml_line_breaks_do_not_glue_words_together() {
    // `<br/>` between spans is a WORD boundary. Stripping it like an
    // inline tag would yield "cuentade", costing both words a lemma.
    let lines = parse_subtitles(NETFLIX_TTML).unwrap();
    assert_eq!(
        lines[1].text,
        "Es buenísimo porque me di cuenta de que sos importante para Go!,"
    );
}

#[test]
fn parses_clock_timed_ttml_and_dur_form() {
    // The other two timing spellings in the wild: clock values, and `dur`
    // instead of `end`.
    let ttml = r#"<?xml version="1.0"?>
<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
<p begin="00:00:01.500" end="00:00:03.000">Hola</p>
<p begin="00:00:05.000" dur="00:00:02.250">Adiós</p>
<p begin="10s" end="12.5s">Fin</p>
</div></body></tt>"#;
    let lines = parse_subtitles(ttml).unwrap();
    assert_eq!(lines.len(), 3, "got: {lines:?}");
    assert_eq!((lines[0].start_ms, lines[0].end_ms), (1500, 3000));
    assert_eq!(
        (lines[1].start_ms, lines[1].end_ms),
        (5000, 7250),
        "dur adds to begin"
    );
    assert_eq!(
        (lines[2].start_ms, lines[2].end_ms),
        (10_000, 12_500),
        "seconds metric"
    );
}

#[test]
fn ttml_decodes_xml_entities() {
    let ttml = r#"<tt><body><div>
<p begin="1s" end="2s">Ana &amp; Juan &lt;3 &#191;s&#237;? &quot;claro&quot;</p>
</div></body></tt>"#;
    let lines = parse_subtitles(ttml).unwrap();
    assert_eq!(lines[0].text, "Ana & Juan <3 ¿sí? \"claro\"");
}

#[test]
fn ttml_skips_untimed_and_empty_cues() {
    let ttml = r#"<tt><body><div>
<p region="r0">no timing at all</p>
<p begin="1s" end="1s">zero length</p>
<p begin="2s" end="3s"><span/></p>
<p begin="4s" end="5s">real</p>
</div></body></tt>"#;
    let lines = parse_subtitles(ttml).unwrap();
    assert_eq!(lines.len(), 1, "got: {lines:?}");
    assert_eq!(lines[0].text, "real");
    assert_eq!(lines[0].index, 0, "indexes are reassigned after filtering");
}

#[test]
fn xml_that_is_not_ttml_is_a_loud_error() {
    // A stray XML file should say what it is, not silently yield nothing.
    let err = parse_subtitles("<?xml version=\"1.0\"?>\n<rss><channel/></rss>")
        .unwrap_err();
    assert!(matches!(err, SubtitleError::Parse(_)), "got: {err:?}");
}

// ── Speaking time ────────────────────────────────────────────────────

fn cue(index: usize, start_ms: i64, end_ms: i64) -> SubtitleLine {
    SubtitleLine {
        index,
        start_ms,
        end_ms,
        text: format!("cue {index}"),
    }
}

#[test]
fn speaking_time_sums_disjoint_cues_and_excludes_gaps() {
    // 1s + 2s of speech with a 5s silence between them → 3s, not 8s.
    let ms = speaking_time_ms(&[cue(0, 1000, 2000), cue(1, 7000, 9000)]);
    assert_eq!(ms, 3000);
}

#[test]
fn speaking_time_merges_overlapping_cues() {
    // [1000,3000] and [2000,4000] overlap → one 3s stretch, not 4s.
    let ms = speaking_time_ms(&[cue(0, 1000, 3000), cue(1, 2000, 4000)]);
    assert_eq!(ms, 3000);
}

#[test]
fn speaking_time_contained_cue_does_not_shrink_or_grow_the_range() {
    // A sign cue inside a dialogue cue adds nothing.
    let ms = speaking_time_ms(&[cue(0, 1000, 5000), cue(1, 2000, 3000)]);
    assert_eq!(ms, 4000);
}

#[test]
fn speaking_time_touching_cues_merge_without_double_count() {
    let ms = speaking_time_ms(&[cue(0, 1000, 2000), cue(1, 2000, 3000)]);
    assert_eq!(ms, 2000);
}

#[test]
fn speaking_time_handles_unsorted_input() {
    let ms = speaking_time_ms(&[cue(1, 7000, 9000), cue(0, 1000, 2000)]);
    assert_eq!(ms, 3000);
}

#[test]
fn speaking_time_of_nothing_is_zero() {
    assert_eq!(speaking_time_ms(&[]), 0);
}
