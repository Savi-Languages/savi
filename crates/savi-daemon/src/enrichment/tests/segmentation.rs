use super::*;

#[test]
fn parse_segmentation_reads_chunks() {
    let text = concat!(
        r#"{"chunks":["#,
        "\n",
        r#"            "#,
        r#"{"surface":"でも","reading":"でも","lemma":"でも","meaning":"but/ho"#,
        r#"wever","grammar":"conjunction"},"#,
        "\n",
        r#"            "#,
        r#"{"surface":"ね","reading":"ね","lemma":"ね","meaning":"right?",""#,
        r#"grammar":"sentence-final particle"}"#,
        "\n",
        r#"        ]}"#,
    );
    let raw = parse_segmentation(text).expect("parses");
    assert_eq!(raw.len(), 2);
    assert_eq!(raw[0].surface, "でも");
    assert_eq!(raw[0].meaning.as_deref(), Some("but/however"));
    assert_eq!(raw[1].surface, "ね");
}

#[test]
fn segment_line_keeps_caption_typos_and_the_models_glosses() {
    let line = "当たり前なんですそれは是ひ食べてくださいエバニラ炒め";
    let split = serde_json::json!({"chunks": [
        {"surface": "当たり前なんです"},
        {"surface": "それは"},
        {"surface": "是非", "reading": "ぜひ", "meaning": "by all means"},
        {"surface": "食べてください"},
        {"surface": "レバニラ炒め", "meaning": "stir-fried liver and chives"}
    ]});
    let base = fake_cloud(serde_json::json!({"text": split.to_string()}));
    let cloud = Cloud {
        base_url: &base,
        jwt: "test-session",
    };
    let cache = tempfile::tempdir().unwrap();
    let analyzer = savi_core::analyzer::JaAnalyzer::new().unwrap();
    let segment = || {
        segment_line(
            &cloud,
            cache.path(),
            "ja",
            line,
            &[],
            &[],
            None,
            &analyzer,
        )
        .expect("the corrected model split is usable")
    };
    let chunks = segment();
    let rendered: String = chunks.iter().map(|c| c.text.as_str()).collect();
    assert_eq!(rendered, line);
    assert_eq!(chunks[2].text, "是ひ");
    assert_eq!(chunks[2].reading.as_deref(), Some("ぜひ"));
    assert_eq!(chunks[2].gloss.as_deref(), Some("by all means"));
    assert_eq!(chunks[4].text, "エバニラ炒め");
    assert_eq!(
        chunks[4].gloss.as_deref(),
        Some("stir-fried liver and chives")
    );
    // The mock serves once. A repeat tap must use the corrected cache.
    assert_eq!(segment()[2].text, "是ひ");
}

#[test]
fn parse_segmentation_tolerates_a_fence_and_drops_empty_surfaces() {
    let text = concat!(
        "```json\n{\"chunks\":[{\"surface\":\"\"},",
        "{\"surface\":\"本\",\"meaning\":\"book\"}]}\n```"
    );
    let raw = parse_segmentation(text).expect("parses");
    assert_eq!(raw.len(), 1, "the empty-surface chunk is dropped");
    assert_eq!(raw[0].surface, "本");
}

#[test]
fn parse_segmentation_rejects_contentless() {
    assert!(parse_segmentation("not json").is_none());
    assert!(parse_segmentation(r#"{"chunks":[]}"#).is_none());
}

#[test]
fn segment_prompt_demands_exact_concatenation_with_the_でも_example() {
    let p = build_segment_prompt("でも、行きたくない", &[], &[], None);
    assert!(
        p.contains("でも at the START"),
        "covers the conjunction case"
    );
    assert!(p.contains("本でも"), "covers the で+も case");
    assert!(
        p.contains("reproduce the line EXACTLY"),
        "hard concatenation requirement"
    );
    assert!(p.contains("でも、行きたくない"), "includes the line");
}

#[test]
fn segment_prompt_includes_the_gist_when_present() {
    let with = build_segment_prompt(
        "猫",
        &[],
        &[],
        Some("A lonely detective adopts a cat."),
    );
    assert!(with.contains("Episode context"));
    assert!(with.contains("A lonely detective adopts a cat."));
    assert!(
        !build_segment_prompt("猫", &[], &[], None).contains("Episode context")
    );
}

#[test]
fn segment_cache_round_trips_and_keys_vary() {
    let dir = tempfile::tempdir().unwrap();
    let key = segment_cache_key("でもね", &[], &[], None);
    assert!(read_segment_cache(dir.path(), &key).is_none());
    let chunks = vec![SegmentChunk {
        text: "でも".into(),
        reading: Some("でも".into()),
        lemma: Some("でも".into()),
        gloss: Some("but".into()),
        grammar: Some("conjunction".into()),
    }];
    write_segment_cache(dir.path(), &key, &chunks);
    assert_eq!(read_segment_cache(dir.path(), &key), Some(chunks));
    assert_ne!(
        key,
        segment_cache_key("でもね", &[], &[], Some("courtroom"))
    );
    assert_ne!(key, segment_cache_key("でもね", &["前".into()], &[], None));
    assert!(key.starts_with("seg-"));
}
