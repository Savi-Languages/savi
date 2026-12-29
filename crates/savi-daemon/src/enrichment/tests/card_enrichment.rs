use super::*;

#[test]
fn parses_a_full_rich_reply() {
    let text = concat!(
        r#"{"#,
        "\n",
        r#"            "pitch_display": "【LHL】 (nakadaka)","#,
        "\n",
        r#"            "core_meaning": "the right to remain silent","#,
        "\n",
        r#"            "metaphorical": "","#,
        "\n",
        r#"            "examples": "#,
        r#"[{"jp":"黙秘する","reading":"もくひする","en":"to remain silent"}],"#,
        "\n",
        r#"            "similar": "#,
        r#"[{"word":"沈黙","reading":"ちんもく","meaning":"silence"}],"#,
        "\n",
        r#"            "opposites": "#,
        r#"[{"word":"自白","reading":"じはく","meaning":"confession"}],"#,
        "\n",
        r#"            "interesting": "a legal term","#,
        "\n",
        r#"            "sentence_translation": "He stays silent.","#,
        "\n",
        r#"            "word_in_context": "here it marks an active "#,
        r#"refusal, not mere quiet","#,
        "\n",
        r#"            "sentence_in_context": "the suspect is "#,
        r#"stonewalling the detective""#,
        "\n",
        r#"        }"#,
    );
    let e = parse_enrichment(text).expect("usable");
    assert_eq!(
        e.core_meaning.as_deref(),
        Some("the right to remain silent")
    );
    assert!(e.metaphorical.is_none(), "empty string trims to None");
    assert_eq!(e.examples[0].reading, "もくひする");
    assert_eq!(e.opposites[0].word, "自白");
    assert_eq!(
        e.word_in_context.as_deref(),
        Some("here it marks an active refusal, not mere quiet")
    );
    assert_eq!(
        e.sentence_in_context.as_deref(),
        Some("the suspect is stonewalling the detective")
    );
}

#[test]
fn prompt_marks_the_target_line_within_the_scene() {
    let prompt = build_prompt(
        "黙秘",
        Some("もくひ"),
        "黙秘します",
        &["何か言いなさい".to_string()],
        "",
        &["弁護士を呼んでください".to_string()],
        &["話す気はありません".to_string()],
        None,
    );
    // The neighbors are present and the target line is marked with ▶.
    assert!(prompt.contains("Surrounding dialogue"));
    assert!(
        prompt.contains("▶  黙秘します"),
        "target line marked: {prompt}"
    );
    assert!(
        prompt.contains("弁護士を呼んでください")
            && prompt.contains("話す気はありません")
    );
    // Both context lenses are requested.
    assert!(
        prompt.contains("word_in_context")
            && prompt.contains("sentence_in_context")
    );
}

#[test]
fn prompt_degrades_to_a_single_line_with_no_neighbors() {
    let prompt = build_prompt("猫", None, "猫が好き", &[], "", &[], &[], None);
    assert!(prompt.contains("Target line: 猫が好き"));
    assert!(!prompt.contains("Surrounding dialogue"));
}

#[test]
fn prompt_includes_the_episode_gist_when_present() {
    let with = build_prompt(
        "猫",
        None,
        "猫が好き",
        &[],
        "",
        &[],
        &[],
        Some("A lonely detective adopts a cat."),
    );
    assert!(with.contains("Episode context"));
    assert!(with.contains("A lonely detective adopts a cat."));
    // Absent when no gist is supplied.
    let without = build_prompt("猫", None, "猫が好き", &[], "", &[], &[], None);
    assert!(!without.contains("Episode context"));
}

#[test]
fn condense_transcript_samples_a_long_episode_within_budget() {
    let lines: Vec<String> =
        (0..5000).map(|i| format!("セリフ{i}です")).collect();
    let out = condense_transcript(&lines);
    assert!(
        out.chars().count() <= MAX_TRANSCRIPT_CHARS * 2,
        "sampled down: {}",
        out.chars().count()
    );
    // A short transcript is returned whole.
    let short = vec!["一".to_string(), "二".to_string()];
    assert_eq!(condense_transcript(&short), "一\n二");
}

#[test]
fn tolerates_a_code_fence_and_drops_blank_items() {
    let text = concat!(
        "```json\n{\"core_meaning\":\"x\",\"examples\":",
        "[{\"jp\":\"\",\"en\":\"\"},{\"jp\":\"あ\",\"en\":\"a\"}]}\n```"
    );
    let e = parse_enrichment(text).expect("usable");
    assert_eq!(e.core_meaning.as_deref(), Some("x"));
    assert_eq!(e.examples.len(), 1, "the blank example is dropped");
}

#[test]
fn extracts_json_from_surrounding_prose() {
    let text = "Sure! Here's the \
         card:\n{\"core_meaning\":\"x\",\"examples\":[]}\nHope it helps!";
    let e = parse_enrichment(text).expect("usable");
    assert_eq!(e.core_meaning.as_deref(), Some("x"));
}

#[test]
fn salvages_a_raw_newline_inside_a_string_value() {
    // The exact gemini-2.5-flash failure: a multi-line string value with a
    // literal newline (invalid JSON), wrapped in a ```json fence. Before
    // the sanitizer this returned None and the card silently lost its
    // enrichment.
    let text = "```json\n{\n\"pitch_display\": \"【LHL】 \
         (nakadaka)\",\n\"core_meaning\": \"first line\nsecond \
         line\"\n}\n```";
    let e = parse_enrichment(text).expect("salvaged despite the raw newline");
    assert_eq!(e.pitch_display.as_deref(), Some("【LHL】 (nakadaka)"));
    assert_eq!(e.core_meaning.as_deref(), Some("first line\nsecond line"));
}

#[test]
fn salvages_a_raw_tab_inside_a_string_value() {
    let e = parse_enrichment("{\"core_meaning\":\"a\tb\"}")
        .expect("salvaged despite the raw tab");
    assert_eq!(e.core_meaning.as_deref(), Some("a\tb"));
}

#[test]
fn escaper_leaves_well_formed_json_and_escapes_untouched() {
    // Newlines BETWEEN fields (outside strings) stay structural; an already
    // escaped \n inside a value is not double-escaped.
    let src = "{\n  \"a\": \"line\\nbreak\",\n  \"b\": \"plain\"\n}";
    assert_eq!(model_json(src), src);
}

#[test]
fn empty_or_contentless_yields_none() {
    assert!(parse_enrichment("not json").is_none());
    assert!(parse_enrichment(r#"{"unrelated":1}"#).is_none());
    assert!(parse_enrichment(r#"{"core_meaning":"","examples":[]}"#).is_none());
}

#[test]
fn cache_round_trips() {
    let dir = tempfile::tempdir().unwrap();
    let key = cache_key("黙秘", "黙秘を続けています", &[], &[], None);
    assert!(read_cache(dir.path(), &key).is_none());
    let e = parse_enrichment(r#"{"core_meaning":"x"}"#).unwrap();
    write_cache(dir.path(), &key, &e);
    assert_eq!(read_cache(dir.path(), &key), Some(e));
}

#[test]
fn cache_key_varies_with_the_surrounding_scene() {
    // The same word + line in two different scenes must not collide — the
    // in-context reading depends on the neighbors.
    let bare = cache_key("黙秘", "黙秘します", &[], &[], None);
    let scene_a =
        cache_key("黙秘", "黙秘します", &["何か言って".into()], &[], None);
    let scene_b =
        cache_key("黙秘", "黙秘します", &["やめろ".into()], &[], None);
    assert_ne!(bare, scene_a);
    assert_ne!(scene_a, scene_b);
    // ...but the identical line re-mined (same neighbors) reuses the cache.
    assert_eq!(
        scene_a,
        cache_key("黙秘", "黙秘します", &["何か言って".into()], &[], None)
    );
    // The episode gist also keys the cache (same line, different episode).
    let gist_a =
        cache_key("黙秘", "黙秘します", &[], &[], Some("courtroom drama"));
    let gist_b =
        cache_key("黙秘", "黙秘します", &[], &[], Some("school comedy"));
    assert_ne!(bare, gist_a);
    assert_ne!(gist_a, gist_b);
}

// ── AI line segmentation ──
