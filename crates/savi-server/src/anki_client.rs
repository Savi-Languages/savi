//! Thin blocking AnkiConnect v6 client (call from `spawn_blocking`).
//!
//! Glue only: response parsing and the import pipeline live in
//! `savi_core::anki` and are tested there. This module's failure mode is
//! "Anki isn't running" — mapped to 502 by the route layer. Id lists are
//! chunked (AnkiConnect handles large arrays, but chunking keeps request
//! bodies bounded and the pipeline is batch-agnostic by design).

use savi_core::anki::{AnkiConnectResponse, CardInfo, CardsInfoResponse, NoteInfo, NotesInfoResponse};

const CHUNK: usize = 500;

fn call<T: serde::de::DeserializeOwned>(
    url: &str,
    action: &str,
    params: serde_json::Value,
) -> Result<T, String> {
    let body = serde_json::json!({ "action": action, "version": 6, "params": params });
    let resp: AnkiConnectResponse<T> = ureq::post(url)
        .send_json(body)
        .map_err(|e| format!("{action}: {e}"))?
        .into_json()
        .map_err(|e| format!("{action}: bad response: {e}"))?;
    resp.into_result().map_err(|e| format!("{action}: {e}"))
}

pub fn deck_names(url: &str) -> Result<Vec<String>, String> {
    call(url, "deckNames", serde_json::json!({}))
}

// ── Card writing (mine → Anki) ───────────────────────────────────────────
//
// The read side above seeds known-word events from an existing deck; this
// side creates new notes. The daemon owns the episode audio and clips a
// single line out of it, so cards carry the word *as actually spoken* — the
// one feature a browser-only miner can't do without a forced-alignment rig.

/// Our note type. A two-field recognition card (sentence on the front, the
/// breakdown on the back), created once and reused. Named so it never
/// collides with the user's own models.
pub const SAVI_MODEL: &str = "savi";

const SAVI_MODEL_CSS: &str = "\
.card { font-family: -apple-system, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif; \
font-size: 20px; color: #e8eaed; background: #171b22; text-align: left; line-height: 1.5; }\n\
.savi-sentence { font-size: 24px; margin-bottom: 6px; }\n\
.savi-target { color: #ffd166; }\n\
.savi-head { font-size: 22px; font-weight: 650; margin: 10px 0 6px; }\n\
.savi-reading { font-size: 15px; color: #4cc2ff; font-weight: 400; margin-left: 8px; }\n\
.savi-pos { font-size: 12px; color: #8a93a0; }\n\
.savi-senses { margin: 4px 0 8px; padding-left: 20px; font-size: 16px; }\n\
.savi-kanji { margin: 8px 0; border-top: 1px solid #2a313c; padding-top: 8px; }\n\
.savi-kanji-char { font-size: 22px; color: #ffd166; }\n\
.savi-kanji-kw { font-weight: 600; }\n\
.savi-kanji-comp { color: #8a93a0; font-size: 13px; }\n\
.savi-kanji-story { color: #b8c0cc; font-size: 14px; margin: 2px 0 8px; }\n\
.savi-ai { font-size: 15px; color: #b8c0cc; margin: 6px 0; }\n\
.savi-audio { margin-top: 10px; }";

/// Create `deck` if it doesn't exist. AnkiConnect's `createDeck` is
/// idempotent — it returns the deck id whether or not the deck already
/// existed, so this is safe to call on every mine.
pub fn create_deck(url: &str, deck: &str) -> Result<(), String> {
    let _id: i64 = call(url, "createDeck", serde_json::json!({ "deck": deck }))?;
    Ok(())
}

/// Ensure the [`SAVI_MODEL`] note type exists. `createModel` errors if the
/// model is already present, so we check `modelNames` first and only create
/// it on first run.
pub fn ensure_savi_model(url: &str) -> Result<(), String> {
    let models: Vec<String> = call(url, "modelNames", serde_json::json!({}))?;
    if models.iter().any(|m| m == SAVI_MODEL) {
        return Ok(());
    }
    let _created: serde_json::Value = call(
        url,
        "createModel",
        serde_json::json!({
            "modelName": SAVI_MODEL,
            "inOrderFields": ["Front", "Back"],
            "css": SAVI_MODEL_CSS,
            "isCloze": false,
            "cardTemplates": [{
                "Name": "Recognition",
                "Front": "{{Front}}",
                "Back": "{{FrontSide}}\n<hr id=answer>\n{{Back}}"
            }]
        }),
    )?;
    Ok(())
}

/// Store a media file by ABSOLUTE PATH. The daemon and AnkiConnect run on the
/// same machine, so we hand Anki the path and skip base64 entirely (Anki
/// copies it into its media folder synchronously). Returns the stored
/// filename. `deleteExisting: true` makes re-mining the same line idempotent.
pub fn store_media_file(url: &str, filename: &str, abs_path: &str) -> Result<String, String> {
    call(
        url,
        "storeMediaFile",
        serde_json::json!({ "filename": filename, "path": abs_path, "deleteExisting": true }),
    )
}

/// Add a note to `deck` using [`SAVI_MODEL`]. Returns the new note id.
/// AnkiConnect rejects duplicates (when `allow_duplicate` is false) with an
/// error that surfaces from [`call`] — the route layer maps it to a friendly
/// "already in Anki".
pub fn add_note(
    url: &str,
    deck: &str,
    front: &str,
    back: &str,
    tags: &[String],
    allow_duplicate: bool,
) -> Result<i64, String> {
    call(
        url,
        "addNote",
        serde_json::json!({
            "note": {
                "deckName": deck,
                "modelName": SAVI_MODEL,
                "fields": { "Front": front, "Back": back },
                "tags": tags,
                "options": { "allowDuplicate": allow_duplicate }
            }
        }),
    )
}

/// findNotes → notesInfo → cardsInfo, chunked. Deck names are quoted in
/// the query (spaces, subdecks: `deck:"Parent::Child"`). cardsInfo
/// intentionally returns the notes' cards in ANY deck — knowledge
/// anywhere counts.
pub fn fetch_deck(url: &str, deck: &str) -> Result<(Vec<NoteInfo>, Vec<CardInfo>), String> {
    let escaped = deck.replace('"', "\\\"");
    let note_ids: Vec<i64> =
        call(url, "findNotes", serde_json::json!({ "query": format!("deck:\"{escaped}\"") }))?;

    let mut notes: Vec<NoteInfo> = Vec::with_capacity(note_ids.len());
    for chunk in note_ids.chunks(CHUNK) {
        let resp: NotesInfoResponse = ureq::post(url)
            .send_json(serde_json::json!({
                "action": "notesInfo", "version": 6, "params": { "notes": chunk }
            }))
            .map_err(|e| format!("notesInfo: {e}"))?
            .into_json()
            .map_err(|e| format!("notesInfo: bad response: {e}"))?;
        notes.extend(resp.into_result().map_err(|e| format!("notesInfo: {e}"))?);
    }

    let card_ids: Vec<i64> = notes.iter().flat_map(|n| n.cards.iter().copied()).collect();
    let mut cards: Vec<CardInfo> = Vec::with_capacity(card_ids.len());
    for chunk in card_ids.chunks(CHUNK) {
        let resp: CardsInfoResponse = ureq::post(url)
            .send_json(serde_json::json!({
                "action": "cardsInfo", "version": 6, "params": { "cards": chunk }
            }))
            .map_err(|e| format!("cardsInfo: {e}"))?
            .into_json()
            .map_err(|e| format!("cardsInfo: bad response: {e}"))?;
        cards.extend(resp.into_result().map_err(|e| format!("cardsInfo: {e}"))?);
    }

    Ok((notes, cards))
}
