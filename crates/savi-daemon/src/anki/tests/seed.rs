use super::*;

#[test]
fn build_seed_events_cleans_skips_and_counts() {
    let notes = [
        note(1, " 黙秘[もくひ][sound:mokuhi.mp3]", vec![10]),
        note(2, "", vec![11]),
        // Word field missing entirely → same skip path as empty.
        NoteInfo {
            note_id: 3,
            model_name: "Basic".into(),
            fields: HashMap::from([(
                "Expression".to_string(),
                NoteField {
                    value: "承認".into(),
                    order: 0,
                },
            )]),
            tags: Vec::new(),
            cards: vec![12],
        },
        note(4, "容疑者は黙秘を続けています。", vec![13]),
        note(5, "黙秘[もくひ]", vec![14]),
    ];
    let cards = [
        card(10, 1, 10, 2),
        card(11, 2, 9, 2),
        card(12, 3, 9, 2),
        card(13, 4, 9, 2),
        card(14, 5, 25, 2),
    ];

    let outcome = build_seed_events(&ja_spec(), &notes, &cards, identity);

    let report = outcome.report;
    assert_eq!(
        report,
        ImportReport {
            total_notes: 5,
            imported: 1,
            skipped_empty: 2,
            skipped_sentence: 1,
            deduped: 1,
        }
    );
    assert_eq!(
        report.total_notes,
        report.imported
            + report.skipped_empty
            + report.skipped_sentence
            + report.deduped
    );

    assert_eq!(outcome.events.len(), 1);
    let ev = &outcome.events[0];
    assert_eq!(ev.kind, WordEventKind::AnkiSeed);
    assert_eq!(ev.lang, "ja");
    assert_eq!(ev.lemma, "黙秘");
    // Dedup kept note 5's stronger 25d signal over note 1's 10d.
    assert_eq!(ev.interval_days, Some(25));
    assert_eq!(ev.source.as_deref(), Some("anki:Mining"));
}

#[test]
fn dedup_keeps_the_highest_interval_within_one_run() {
    let notes = [
        note(1, "承認", vec![10]),
        note(2, "承認", vec![11]),
        note(3, "承認", vec![12]),
        note(4, "弊社", vec![13]),
    ];
    let cards = [
        card(10, 1, 5, 2),
        card(11, 2, 30, 2),
        card(12, 3, 2, 2),
        card(13, 4, 1, 2),
    ];

    let outcome = build_seed_events(&ja_spec(), &notes, &cards, identity);

    assert_eq!(outcome.report.imported, 2);
    assert_eq!(outcome.report.deduped, 2);
    // First-seen order is preserved; 承認 carries the max interval.
    let pairs: Vec<(&str, Option<i64>)> = outcome
        .events
        .iter()
        .map(|e| (e.lemma.as_str(), e.interval_days))
        .collect();
    assert_eq!(pairs, vec![("承認", Some(30)), ("弊社", Some(1))]);
}

#[test]
fn lemmatizer_maps_surface_forms_and_falls_back_to_identity() {
    let notes = [
        note(1, "続けて", vec![10]),
        note(2, "続けます", vec![11]),
        note(3, "黙秘", vec![12]),
    ];
    let cards = [card(10, 1, 3, 2), card(11, 2, 7, 2), card(12, 3, 1, 2)];

    // Fake analyzer: folds both 続け* surface forms to the dictionary
    // form; knows nothing about 黙秘 (identity fallback).
    let lemmatize = |s: &str| match s {
        "続けて" | "続けます" => vec!["続ける".to_string()],
        _ => Vec::new(),
    };

    let outcome = build_seed_events(&ja_spec(), &notes, &cards, lemmatize);

    // Dedup happens AFTER lemmatization: both surface forms collapse.
    let pairs: Vec<(&str, Option<i64>)> = outcome
        .events
        .iter()
        .map(|e| (e.lemma.as_str(), e.interval_days))
        .collect();
    assert_eq!(pairs, vec![("続ける", Some(7)), ("黙秘", Some(1))]);
    assert_eq!(outcome.report.deduped, 1);
}

#[test]
fn seed_all_words_seeds_every_content_lemma_of_a_sentence_card() {
    // A sentence-mining card (reading in parens) the user knows.
    let word = "店を出た旦那様は仕事に行った。 (みせ を で た だんな さま は しごと に いっ た)";
    let notes = [note(1, word, vec![10])];
    let cards = [card(10, 1, 60, 2)]; // mature
                                      // Fake analyzer: content lemmas of
                                      // the cleaned, paren-stripped clause.
    let lemmatize = |s: &str| {
        assert!(
            !s.contains('('),
            "reading parens should be stripped, got {s:?}"
        );
        if s.contains('店') {
            vec![
                "店".into(),
                "出る".into(),
                "旦那様".into(),
                "仕事".into(),
                "行く".into(),
            ]
        } else {
            Vec::new()
        }
    };

    // Sentence-aware: every content word lands.
    let all = ImportSpec {
        lang: "ja".into(),
        deck: "Japanese".into(),
        word_field: "Word".into(),
        seed_all_words: true,
    };
    let out = build_seed_events(&all, &notes, &cards, lemmatize);
    let lemmas: Vec<&str> =
        out.events.iter().map(|e| e.lemma.as_str()).collect();
    assert_eq!(lemmas, vec!["店", "出る", "旦那様", "仕事", "行く"]);
    assert_eq!(out.report.imported, 5);

    // Strict mode skips the same card as a sentence (the old behavior).
    let strict = ImportSpec {
        seed_all_words: false,
        ..all
    };
    let out2 = build_seed_events(&strict, &notes, &cards, lemmatize);
    assert_eq!(out2.events.len(), 0);
    assert_eq!(out2.report.skipped_sentence, 1);
}

// ── End-to-end with the store ────────────────────────────────────────

#[test]
fn end_to_end_mature_seeds_known_young_and_suspended_seed_word_box() {
    let store = EventStore::open_in_memory().unwrap();
    let outcome =
        build_seed_events(&ja_spec(), &parse_notes(), &parse_cards(), identity);

    assert_eq!(
        outcome.report,
        ImportReport {
            total_notes: 4,
            imported: 3,
            skipped_empty: 0,
            skipped_sentence: 1,
            deduped: 0,
        }
    );

    let inserted = apply_seed(&store, &outcome.events).unwrap();
    assert_eq!(inserted, 3);

    // 60d ≥ 21d mature → Known (invisible to reports).
    assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
    // Suspended-only note: intervals 40/25 are mature but every card is
    // suspended → aggregates to 0 → word box, per the design table.
    assert_eq!(
        store.bucket_of("ja", "弊社").unwrap(),
        Some(Bucket::WordBox)
    );
    // Learning card with negative (seconds) interval → 0 → word box.
    assert_eq!(
        store.bucket_of("ja", "取り締まり").unwrap(),
        Some(Bucket::WordBox)
    );
}

#[test]
fn replaying_the_same_outcome_is_idempotent() {
    let store = EventStore::open_in_memory().unwrap();
    let outcome =
        build_seed_events(&ja_spec(), &parse_notes(), &parse_cards(), identity);

    assert_eq!(apply_seed(&store, &outcome.events).unwrap(), 3);
    // Same events (same UUIDs) again — e.g. a retry after a crash.
    assert_eq!(apply_seed(&store, &outcome.events).unwrap(), 0);

    assert_eq!(store.count_word_events("ja", "黙秘").unwrap(), 1);
    assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
}

#[test]
fn fresh_reimport_with_matured_interval_flows_to_known() {
    let store = EventStore::open_in_memory().unwrap();
    let notes = parse_notes();
    let mut cards = parse_cards();

    let first = build_seed_events(&ja_spec(), &notes, &cards, identity);
    apply_seed(&store, &first.events).unwrap();
    assert_eq!(
        store.bucket_of("ja", "取り締まり").unwrap(),
        Some(Bucket::WordBox)
    );

    // A month later 取り締まり graduated: its card is now a mature review
    // card. Re-running the import builds FRESH events (new UUIDs)…
    let c = cards
        .iter_mut()
        .find(|c| c.card_id == 1714329600105)
        .unwrap();
    c.interval = MATURE_INTERVAL_DAYS + 9;
    c.queue = 2;
    let second = build_seed_events(&ja_spec(), &notes, &cards, identity);

    let first_id = &first.events.iter().find(|e| e.lemma == "黙秘").unwrap().id;
    let second_id =
        &second.events.iter().find(|e| e.lemma == "黙秘").unwrap().id;
    assert_ne!(first_id, second_id, "re-runs must emit fresh UUIDs");

    // …so all three rows insert as NEW evidence…
    assert_eq!(apply_seed(&store, &second.events).unwrap(), 3);
    assert_eq!(store.count_word_events("ja", "取り締まり").unwrap(), 2);

    // …and "latest explicit evidence wins" promotes the lemma.
    assert_eq!(
        store.bucket_of("ja", "取り締まり").unwrap(),
        Some(Bucket::Known)
    );
    // Unchanged lemmas keep their buckets.
    assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
    assert_eq!(
        store.bucket_of("ja", "弊社").unwrap(),
        Some(Bucket::WordBox)
    );
}
