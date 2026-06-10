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
