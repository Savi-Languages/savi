use super::*;

fn base<'a>() -> CardInput<'a> {
    CardInput {
        term: "黙秘",
        surface: Some("黙秘"),
        reading: Some("もくひ"),
        sentence: "黙秘を続けています",
        entries: &[],
        kanji: &[],
        furigana: &[],
        enrichment: None,
        image_filename: None,
        audio_filename: None,
    }
}

#[test]
fn front_carries_the_sentence_with_the_surface_bolded() {
    let card = build_card(&base());
    assert!(card.front.contains("sentence-front"));
    assert!(card.front.contains("黙秘</b>"), "front: {}", card.front);
    assert!(card.front.contains("を続けています"));
}

#[test]
fn basic_back_uses_dictionary_glosses_when_no_enrichment() {
    let entries = [CardEntry {
        kanji: vec![],
        readings: vec!["もくひ".into()],
        senses: vec![CardSense {
            pos: vec!["Noun".into()],
            glosses: vec!["silence".into()],
        }],
    }];
    let card = build_card(&CardInput {
        entries: &entries,
        ..base()
    });
    assert!(card.back.contains("💡 Meanings"));
    assert!(card.back.contains("silence"));
    assert_eq!(card.tags, vec!["savi".to_string()]);
}

#[test]
fn rich_back_renders_ondoku_sections() {
    let enrich = CardEnrichment {
        pitch_display: Some("【LHL】 (nakadaka)".into()),
        core_meaning: Some("the right to remain silent".into()),
        metaphorical: Some("staying tight-lipped".into()),
        examples: vec![CardExample {
            jp: "黙秘する".into(),
            reading: "もくひする".into(),
            en: "to remain silent".into(),
        }],
        similar: vec![CardRelated {
            word: "沈黙".into(),
            reading: "ちんもく".into(),
            meaning: "silence".into(),
        }],
        opposites: vec![CardRelated {
            word: "自白".into(),
            reading: "じはく".into(),
            meaning: "confession".into(),
        }],
        interesting: Some("a legal term".into()),
        sentence_translation: Some(
            "He keeps exercising his right to silence.".into(),
        ),
        contextual_meaning: None,
        word_in_context: Some(
            "here it marks an active refusal, not mere quiet".into(),
        ),
        sentence_in_context: Some(
            "the suspect is stonewalling the detective".into(),
        ),
    };
    let back = build_card(&CardInput {
        enrichment: Some(&enrich),
        ..base()
    })
    .back;
    assert!(back.contains("【LHL】 (nakadaka)"));
    assert!(back.contains("💡 Meaning"));
    assert!(back.contains("the right to remain silent"));
    assert!(back.contains("🧾 Examples"));
    assert!(back.contains("to remain silent"));
    assert!(back.contains("🔁 Similar Words") && back.contains("沈黙"));
    assert!(back.contains("⚖️ Opposites") && back.contains("自白"));
    assert!(back.contains("✨ Note") && back.contains("a legal term"));
    assert!(back.contains("🔍 In Context"));
    assert!(back.contains("right to silence"));
    // Both context lenses render, each under its own label.
    assert!(
        back.contains("Word in context") && back.contains("active refusal")
    );
    assert!(
        back.contains("Scene &amp; subtext") && back.contains("stonewalling")
    );
    // Rich card replaces the raw gloss list.
    assert!(!back.contains("💡 Meanings"));
}

#[test]
fn legacy_contextual_meaning_falls_back_under_word_in_context() {
    // Enrichments cached before the word/sentence split only have
    // `contextual_meaning`; it must still surface (under "Word in
    // context").
    let enrich = CardEnrichment {
        contextual_meaning: Some("refusing to answer here".into()),
        ..Default::default()
    };
    let back = build_card(&CardInput {
        enrichment: Some(&enrich),
        ..base()
    })
    .back;
    assert!(back.contains("🔍 In Context"));
    assert!(
        back.contains("Word in context")
            && back.contains("refusing to answer here")
    );
    assert!(
        !back.contains("Scene &amp; subtext"),
        "no scene field in legacy data"
    );
}

#[test]
fn screenshot_and_audio_render_when_present() {
    let card = build_card(&CardInput {
        image_filename: Some("savi_netflix_1_3.jpg"),
        audio_filename: Some("savi_netflix_1_3.m4a"),
        ..base()
    });
    assert!(card
        .back
        .contains("<img class=\"savi-shot\" src=\"savi_netflix_1_3.jpg\">"));
    assert!(card.back.contains("[sound:savi_netflix_1_3.m4a]"));
    // And absent when not provided.
    assert!(!build_card(&base()).back.contains("savi-shot"));
}

#[test]
fn furigana_section_renders_ruby_and_highlights_the_target() {
    let furi = [
        CardFuriganaToken {
            text: "黙秘".into(),
            reading: Some("もくひ".into()),
            is_target: true,
        },
        CardFuriganaToken {
            text: "を".into(),
            reading: None,
            is_target: false,
        },
    ];
    let back = build_card(&CardInput {
        furigana: &furi,
        ..base()
    })
    .back;
    assert!(back.contains("読み方"));
    assert!(back.contains("<ruby>黙秘<rt>もくひ</rt></ruby>"));
    assert!(back.contains("furigana-target"));
}

#[test]
fn kanji_block_renders_readings_components_story_and_examples() {
    let kanji = [CardKanji {
        ch: '黙',
        keyword: "silence".into(),
        on: vec!["モク".into(), "ボク".into()],
        kun: vec!["だま.る".into()],
        meanings: vec!["silence".into()],
        components: vec!["dog".into(), "black".into()],
        story: Some("the black dog stays silent".into()),
        community_story: Some(
            "a computer and chihuahua thrown on the fire".into(),
        ),
        examples: vec![CardKanjiExample {
            word: "沈黙".into(),
            reading: "ちんもく".into(),
        }],
    }];
    let back = build_card(&CardInput {
        kanji: &kanji,
        ..base()
    })
    .back;
    // On/Kun render as labelled rows of individual chips, not a crammed
    // line.
    assert!(back.contains("kanji-reading-chip"), "reading chips: {back}");
    assert!(
        back.contains(">モク</span>") && back.contains(">ボク</span>"),
        "separate on chips"
    );
    assert!(back.contains(">だま.る</span>"), "kun chip");
    assert!(
        back.contains("kanji-reading-label"),
        "on/kun labels present"
    );
    assert!(back.contains("構成: dog, black"), "components");
    assert!(
        !back.contains("the black dog stays silent"),
        "personal story excluded"
    );
    // Only the community RTK story renders.
    assert!(
        back.contains("a computer and chihuahua thrown on the fire"),
        "community story"
    );
    assert!(
        !back.contains(">Mine</span>") && back.contains(">RTK</span>"),
        "RTK only: {back}"
    );
    assert!(back.contains("沈黙（ちんもく）"), "example word");
}

#[test]
fn personal_story_is_not_a_fallback_when_rtk_is_missing() {
    // Missing community data must not fall back to a personal story.
    let kanji = [CardKanji {
        ch: '黙',
        keyword: "silence".into(),
        on: vec![],
        kun: vec![],
        meanings: vec!["silence".into()],
        components: vec![],
        story: Some("only mine".into()),
        community_story: None,
        examples: vec![],
    }];
    let back = build_card(&CardInput {
        kanji: &kanji,
        ..base()
    })
    .back;
    assert!(!back.contains("only mine"));
    assert!(
        !back.contains("kanji-story-src"),
        "no label for a lone story"
    );
}

#[test]
fn html_in_data_is_escaped() {
    let card = build_card(&CardInput {
        sentence: "a <b> & c",
        surface: Some("x"),
        ..base()
    });
    assert!(card.front.contains("&lt;b&gt;") && card.front.contains("&amp;"));
    assert!(!card.front.contains("<b> &"));
}

#[test]
fn a_word_with_nothing_still_builds_a_valid_card() {
    let card = build_card(&CardInput {
        reading: None,
        ..base()
    });
    assert!(card.front.contains("黙秘"));
    assert!(card.back.contains("黙秘"));
}
