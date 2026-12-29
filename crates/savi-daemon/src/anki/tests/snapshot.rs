use super::*;

#[test]
fn knowledge_snapshot_prefers_highlighted_target() {
    let notes = [NoteInfo {
        note_id: 1,
        model_name: "Mining".into(),
        fields: HashMap::from([
            (
                "Sentence".into(),
                NoteField {
                    value: "彼は<b class=\"target\">黙秘を続ける</b>つもりだ。"
                        .into(),
                    order: 0,
                },
            ),
            (
                "Text".into(),
                NoteField {
                    value: "{{c1::取り締まり}}が強化された。".into(),
                    order: 1,
                },
            ),
        ]),
        tags: vec![],
        cards: vec![10],
    }];
    let cards = [CardInfo {
        card_id: 10,
        note: 1,
        interval: 45,
        queue: 2,
        reps: 8,
    }];

    let snapshot =
        build_knowledge_snapshot("ja", 1234, &notes, &cards, |text| {
            if text.chars().any(|c| ('\u{3040}'..='\u{9fff}').contains(&c)) {
                vec![text.to_string()]
            } else {
                vec![]
            }
        });

    assert_eq!(snapshot.observed_at_ms, 1234);
    assert_eq!(snapshot.entries.len(), 1);
    assert_eq!(snapshot.entries[0].text, "黙秘を続ける");
    assert_eq!(snapshot.entries[0].method, "highlighted target");
    assert_eq!(snapshot.entries[0].interval_days, 45);
    assert!(snapshot.entries[0].reviewed);
    assert!(!snapshot.entries[0].suspended);
}

#[test]
fn knowledge_snapshot_uses_prompt_fallback_and_deduplicates_strongest_card() {
    let notes = [
        NoteInfo {
            note_id: 1,
            model_name: "Basic".into(),
            fields: HashMap::from([(
                "Expression".into(),
                NoteField {
                    value: "弊社".into(),
                    order: 0,
                },
            )]),
            tags: vec![],
            cards: vec![10],
        },
        NoteInfo {
            note_id: 2,
            model_name: "Basic".into(),
            fields: HashMap::from([(
                "Front".into(),
                NoteField {
                    value: "弊社".into(),
                    order: 0,
                },
            )]),
            tags: vec![],
            cards: vec![11],
        },
    ];
    let cards = [
        CardInfo {
            card_id: 10,
            note: 1,
            interval: 5,
            queue: -1,
            reps: 2,
        },
        CardInfo {
            card_id: 11,
            note: 2,
            interval: 60,
            queue: 2,
            reps: 12,
        },
    ];

    let snapshot = build_knowledge_snapshot("ja", 99, &notes, &cards, |text| {
        (!text.is_empty())
            .then(|| text.to_string())
            .into_iter()
            .collect()
    });

    assert_eq!(snapshot.entries.len(), 1);
    assert_eq!(snapshot.entries[0].text, "弊社");
    assert_eq!(snapshot.entries[0].method, "whole card prompt");
    assert_eq!(snapshot.entries[0].interval_days, 60);
    assert!(snapshot.entries[0].reviewed);
    assert!(!snapshot.entries[0].suspended);
}

#[test]
fn knowledge_snapshot_extracts_cloze_target_without_the_sentence() {
    let notes = [NoteInfo {
        note_id: 1,
        model_name: "Cloze".into(),
        fields: HashMap::from([(
            "Text".into(),
            NoteField {
                value: "{{c1::取り締まり::reading}}が強化された。".into(),
                order: 0,
            },
        )]),
        tags: vec![],
        cards: vec![10],
    }];
    let cards = [CardInfo {
        card_id: 10,
        note: 1,
        interval: 3,
        queue: 2,
        reps: 1,
    }];
    let snapshot =
        build_knowledge_snapshot("ja", 1, &notes, &cards, |_| vec!["x".into()]);
    assert_eq!(snapshot.entries[0].text, "取り締まり");
    assert_eq!(snapshot.entries[0].method, "highlighted target");
}

#[test]
fn knowledge_snapshot_skips_english_preferred_field_for_japanese_text() {
    let notes = [NoteInfo {
        note_id: 1,
        model_name: "Reversed".into(),
        fields: HashMap::from([
            (
                "Front".into(),
                NoteField {
                    value: "our company".into(),
                    order: 0,
                },
            ),
            (
                "Back".into(),
                NoteField {
                    value: "弊社です。".into(),
                    order: 1,
                },
            ),
        ]),
        tags: vec![],
        cards: vec![10],
    }];
    let cards = [CardInfo {
        card_id: 10,
        note: 1,
        interval: 8,
        queue: 2,
        reps: 2,
    }];
    let snapshot = build_knowledge_snapshot("ja", 1, &notes, &cards, |text| {
        text.chars()
            .any(|c| ('\u{3040}'..='\u{9fff}').contains(&c))
            .then(|| text.to_string())
            .into_iter()
            .collect()
    });
    assert_eq!(snapshot.entries[0].text, "弊社です。");
    assert_eq!(snapshot.entries[0].method, "whole card prompt");
}

#[test]
fn malformed_b_tag_never_panics_the_collection_snapshot() {
    for malformed in ["<bあいう", "<b", "<body>本文</body>", "<br>本文"]
    {
        let note = NoteInfo {
            note_id: 1,
            model_name: "Malformed".into(),
            fields: HashMap::from([(
                "Expression".into(),
                NoteField {
                    value: malformed.into(),
                    order: 0,
                },
            )]),
            tags: vec![],
            cards: vec![10],
        };
        let cards = [CardInfo {
            card_id: 10,
            note: 1,
            interval: 1,
            queue: 2,
            reps: 1,
        }];
        let _ = build_knowledge_snapshot("ja", 1, &[note], &cards, |_| {
            vec!["x".into()]
        });
    }
}

#[test]
fn reviewed_card_in_relearning_or_buried_still_counts_as_reviewed() {
    for queue in [1, -2, -3] {
        let notes = [note(1, "黙秘", vec![10])];
        let cards = [CardInfo {
            card_id: 10,
            note: 1,
            interval: 60,
            queue,
            reps: 8,
        }];
        let snapshot =
            build_knowledge_snapshot("ja", 1, &notes, &cards, |_| {
                vec!["x".into()]
            });
        assert!(snapshot.entries[0].reviewed, "queue {queue}");
        assert!(!snapshot.entries[0].suspended, "queue {queue}");
    }
}
