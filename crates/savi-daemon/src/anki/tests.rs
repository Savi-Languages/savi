use super::*;

use savi_core::vocab::{Bucket, WordEventKind, MATURE_INTERVAL_DAYS};

// ── Realistic AnkiConnect v6 fixtures ────────────────────────────────
// A Japanese mining deck: (1) a furigana+sound word note, (2) a
// sentence-mining note, (3) a suspended-only note with HTML + entity
// noise, (4) an okurigana multi-segment furigana note whose only card
// is in a learning step (negative interval).

const NOTES_INFO_JSON: &str = r#"{
    "result": [
        {
            "noteId": 1714329600001,
            "profile": "Khalifa",
            "modelName": "JP Mining Note",
            "tags": ["mining", "drama"],
            "fields": {
                "Word": {
                    "value": " 黙秘[もくひ][sound:mokuhi_word.mp3]",
                    "order": 0
                },
                "Sentence": {
                    "value": "容疑者は 黙秘[もくひ]を 続[つづ]けています。",
                    "order": 1
                },
                "Meaning": {"value": "keeping silent", "order": 2}
            },
            "mod": 1717286400,
            "cards": [1714329600101]
        },
        {
            "noteId": 1714329600002,
            "profile": "Khalifa",
            "modelName": "JP Mining Note",
            "tags": [],
            "fields": {
                "Word": {"value": "容疑者は黙秘を続けています。", "order": 0},
                "Sentence": {"value": "", "order": 1},
                "Meaning": {
                    "value": "(accidental sentence card)",
                    "order": 2
                }
            },
            "mod": 1717286401,
            "cards": [1714329600102]
        },
        {
            "noteId": 1714329600003,
            "profile": "Khalifa",
            "modelName": "JP Mining Note",
            "tags": ["leech", "suspended"],
            "fields": {
                "Word": {"value": "<b>弊社</b>&nbsp;", "order": 0},
                "Sentence": {"value": "", "order": 1},
                "Meaning": {"value": "our company (humble)", "order": 2}
            },
            "mod": 1717286402,
            "cards": [1714329600103, 1714329600104]
        },
        {
            "noteId": 1714329600004,
            "profile": "Khalifa",
            "modelName": "JP Mining Note",
            "tags": ["mining"],
            "fields": {
                "Word": {"value": " 取[と]り 締[し]まり", "order": 0},
                "Sentence": {"value": "", "order": 1},
                "Meaning": {"value": "control; crackdown", "order": 2}
            },
            "mod": 1717286403,
            "cards": [1714329600105]
        }
    ],
    "error": null
}"#;

const CARDS_INFO_JSON: &str = r#"{
    "result": [
        {
            "cardId": 1714329600101,
            "note": 1714329600001,
            "deckName": "Mining",
            "modelName": "JP Mining Note",
            "fieldOrder": 0,
            "css": ".card { font-family: sans-serif; }",
            "interval": 60,
            "ord": 0,
            "type": 2,
            "queue": 2,
            "due": 20543,
            "reps": 14,
            "lapses": 1,
            "left": 0,
            "mod": 1717280000
        },
        {
            "cardId": 1714329600102,
            "note": 1714329600002,
            "deckName": "Mining",
            "interval": 4,
            "type": 2,
            "queue": 2,
            "due": 20120,
            "reps": 3,
            "lapses": 0
        },
        {
            "cardId": 1714329600103,
            "note": 1714329600003,
            "deckName": "Mining",
            "interval": 40,
            "type": 2,
            "queue": -1,
            "due": 19990,
            "reps": 21,
            "lapses": 7
        },
        {
            "cardId": 1714329600104,
            "note": 1714329600003,
            "deckName": "Mining",
            "interval": 25,
            "type": 2,
            "queue": -1,
            "due": 19991,
            "reps": 18,
            "lapses": 5
        },
        {
            "cardId": 1714329600105,
            "note": 1714329600004,
            "deckName": "Mining",
            "interval": -600,
            "type": 1,
            "queue": 1,
            "due": 1717286500,
            "reps": 1,
            "lapses": 0
        }
    ],
    "error": null
}"#;

fn parse_notes() -> Vec<NoteInfo> {
    serde_json::from_str::<NotesInfoResponse>(NOTES_INFO_JSON)
        .unwrap()
        .into_result()
        .unwrap()
}

fn parse_cards() -> Vec<CardInfo> {
    serde_json::from_str::<CardsInfoResponse>(CARDS_INFO_JSON)
        .unwrap()
        .into_result()
        .unwrap()
}

fn ja_spec() -> ImportSpec {
    ImportSpec {
        lang: "ja".into(),
        deck: "Mining".into(),
        word_field: "Word".into(),
        seed_all_words: false,
    }
}

fn identity(_: &str) -> Vec<String> {
    Vec::new()
}

fn note(id: i64, word: &str, cards: Vec<i64>) -> NoteInfo {
    NoteInfo {
        note_id: id,
        model_name: "JP Mining Note".into(),
        fields: HashMap::from([(
            "Word".to_string(),
            NoteField {
                value: word.into(),
                order: 0,
            },
        )]),
        tags: Vec::new(),
        cards,
    }
}

fn card(card_id: i64, note: i64, interval: i64, queue: i64) -> CardInfo {
    CardInfo {
        card_id,
        note,
        interval,
        queue,
        reps: 0,
    }
}

// ── Serde shapes ─────────────────────────────────────────────────────

#[test]
fn notes_info_payload_parses_with_unknown_keys_ignored() {
    let notes = parse_notes();
    assert_eq!(notes.len(), 4);

    let first = &notes[0];
    assert_eq!(first.note_id, 1714329600001);
    assert_eq!(first.model_name, "JP Mining Note");
    assert_eq!(first.tags, vec!["mining".to_string(), "drama".to_string()]);
    assert_eq!(first.cards, vec![1714329600101]);
    let word = &first.fields["Word"];
    assert_eq!(word.value, " 黙秘[もくひ][sound:mokuhi_word.mp3]");
    assert_eq!(word.order, 0);
}

#[test]
fn cards_info_payload_parses_via_envelope() {
    let cards = parse_cards();
    assert_eq!(cards.len(), 5);
    assert_eq!(
        cards[0],
        CardInfo {
            card_id: 1714329600101,
            note: 1714329600001,
            interval: 60,
            queue: 2,
            reps: 14,
        }
    );
    assert_eq!(cards[2].queue, QUEUE_SUSPENDED);
    assert_eq!(cards[4].interval, -600);
}

#[test]
fn envelope_error_and_missing_result_surface_as_errors() {
    let err = serde_json::from_str::<NotesInfoResponse>(
        r#"{"result": null, "error": "deck was not found: Mining"}"#,
    )
    .unwrap()
    .into_result()
    .unwrap_err();
    assert_eq!(
        err,
        AnkiConnectError::Api("deck was not found: Mining".into())
    );

    let err = serde_json::from_str::<NotesInfoResponse>(
        r#"{"result": null, "error": null}"#,
    )
    .unwrap()
    .into_result()
    .unwrap_err();
    assert_eq!(err, AnkiConnectError::MissingResult);
}

#[test]
fn deleted_note_placeholder_parses_and_is_skipped_as_empty() {
    // AnkiConnect returns {} for notes deleted between findNotes and
    // notesInfo — they must degrade to a skip, not kill the import.
    let notes = serde_json::from_str::<NotesInfoResponse>(
        r#"{"result": [{}], "error": null}"#,
    )
    .unwrap()
    .into_result()
    .unwrap();
    let outcome = build_seed_events(&ja_spec(), &notes, &[], identity);
    assert_eq!(outcome.events.len(), 0);
    assert_eq!(outcome.report.skipped_empty, 1);
    assert_eq!(outcome.report.total_notes, 1);
}

// ── clean_field ──────────────────────────────────────────────────────

mod fields;
mod intervals;
mod seed;
mod snapshot;
