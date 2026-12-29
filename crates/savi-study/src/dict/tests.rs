use super::*;

fn all_glosses(entries: &[DictEntry]) -> Vec<String> {
    entries
        .iter()
        .flat_map(|e| e.senses.iter())
        .flat_map(|s| s.glosses.iter())
        .cloned()
        .collect()
}

#[test]
fn looks_up_a_common_kanji_word() {
    let entries = lookup("猫");
    assert!(!entries.is_empty(), "猫 should be in JMdict");
    let glosses = all_glosses(&entries);
    assert!(
        glosses.iter().any(|g| g.to_lowercase().contains("cat")),
        "expected 'cat' among glosses, got {glosses:?}"
    );
    // The reading is carried for display.
    assert!(entries
        .iter()
        .any(|e| e.readings.iter().any(|r| r == "ねこ")));
}

#[test]
fn looks_up_by_kana_reading_too() {
    assert!(
        !lookup("ねこ").is_empty(),
        "the reading ねこ should resolve"
    );
}

#[test]
fn unknown_term_is_empty() {
    assert!(lookup("ぜったいにじしょにのっていないことば").is_empty());
}

#[test]
fn warm_indexes_many_forms() {
    assert!(
        warm() > 10_000,
        "the embedded dataset should index many forms"
    );
}

#[test]
fn ranks_the_common_meaning_ahead_of_rare_homonyms() {
    // The reported bug: hovering ない surfaced rare homonyms (earthquake /
    // deceased) ahead of the everyday 無い ("not; nonexistent"). Ranking by
    // commonness must put the common meaning first.
    let entries = lookup("ない");
    assert!(!entries.is_empty(), "ない should resolve");
    // 地震 ("earthquake") carries ない only as a rare alternate reading; the
    // everyday meaning (無い / the kana ない, "not; nonexistent") must rank
    // first.
    let first = all_glosses(&entries)
        .first()
        .cloned()
        .unwrap_or_default()
        .to_lowercase();
    assert!(
        !first.contains("earthquake") && !first.contains("inside"),
        "common meaning must outrank rare homonyms; first gloss = {first:?}"
    );
}

#[test]
fn merges_an_over_split_compound_and_keeps_the_line_intact() {
    // IPADIC splits 理事長 into 理事 + 長; 理事長 is a JMdict headword, so merge.
    let tokens = vec![
        AnnotatedToken {
            text: "理事".into(),
            reading: Some("りじ".into()),
            lemma: Some("理事".into()),
        },
        AnnotatedToken {
            text: "長".into(),
            reading: Some("ちょう".into()),
            lemma: Some("長".into()),
        },
        AnnotatedToken {
            text: "選".into(),
            reading: Some("せん".into()),
            lemma: Some("選".into()),
        },
    ];
    let merged = merge_compounds("ja", tokens);
    assert_eq!(merged.len(), 2, "理事+長 merge; 選 stays: {merged:?}");
    assert_eq!(merged[0].text, "理事長");
    assert_eq!(merged[0].reading.as_deref(), Some("りじちょう"));
    assert_eq!(merged[0].lemma.as_deref(), Some("理事長"));
    // Surfaces still concatenate back to the original line.
    let joined: String = merged.iter().map(|t| t.text.clone()).collect();
    assert_eq!(joined, "理事長選");
}

#[test]
fn merge_leaves_non_compounds_untouched() {
    let tokens = vec![
        AnnotatedToken {
            text: "猫".into(),
            reading: Some("ねこ".into()),
            lemma: Some("猫".into()),
        },
        AnnotatedToken {
            text: "が".into(),
            reading: None,
            lemma: None,
        },
    ];
    let merged = merge_compounds("ja", tokens.clone());
    assert_eq!(merged, tokens, "猫 + が is not a headword; no merge");
}

#[test]
fn non_japanese_languages_are_returned_untouched() {
    // The merger exists to repair IPADIC's segmentation against JMdict.
    // Running it over French or German is at best wasted index lookups and
    // at worst a silent fusion of two real words into one "compound" the
    // learner never met — and since SV-33 those languages actually reach
    // /v2/tokenize, /v2/segment and the annotated-episode route.
    //
    // Built from a punctuation-joined run on purpose: whitespace gaps
    // already stop a merge, so anything that COULD fuse has to be joined by
    // something else (`l'ami`, `E-Mail`).
    let tokens = vec![
        AnnotatedToken {
            text: "l".into(),
            reading: None,
            lemma: None,
        },
        AnnotatedToken {
            text: "'".into(),
            reading: None,
            lemma: None,
        },
        AnnotatedToken {
            text: "ami".into(),
            reading: None,
            lemma: Some("ami".into()),
        },
    ];
    for lang in ["fr", "de", "es", "en", ""] {
        assert_eq!(
            merge_compounds(lang, tokens.clone()),
            tokens,
            "{lang} must pass through"
        );
    }
}

#[test]
fn grammar_note_leads_for_function_words() {
    let wa = grammar_entry("は").expect("は is a particle");
    assert_eq!(wa.readings, vec!["は".to_string()]);
    assert_eq!(wa.senses[0].pos, vec!["Particle".to_string()]);
    assert!(
        wa.senses[0].glosses[0].contains("topic"),
        "got {:?}",
        wa.senses[0].glosses
    );

    let nai = grammar_entry("ない").expect("ない is an auxiliary");
    assert!(nai.senses[0].glosses[0].to_lowercase().contains("negative"));
}

#[test]
fn grammar_note_is_none_for_content_words() {
    assert!(grammar_entry("猫").is_none());
    assert!(grammar_entry("理事長").is_none());
}
