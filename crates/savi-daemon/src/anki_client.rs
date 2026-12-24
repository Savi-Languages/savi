//! Thin blocking AnkiConnect v6 client (call from `spawn_blocking`).
//!
//! Glue only: response parsing and the import pipeline live in
//! `crate::anki` and are tested there. This module's failure mode is
//! "Anki isn't running" — mapped to 502 by the route layer. Id lists are
//! chunked (AnkiConnect handles large arrays, but chunking keeps request
//! bodies bounded and the pipeline is batch-agnostic by design).

use crate::anki::{
    AnkiConnectResponse, CardInfo, CardsInfoResponse, NoteInfo,
    NotesInfoResponse,
};

const CHUNK: usize = 500;

fn call<T: serde::de::DeserializeOwned>(
    url: &str,
    action: &str,
    params: serde_json::Value,
) -> Result<T, String> {
    let body =
        serde_json::json!({ "action": action, "version": 6, "params": params });
    let resp: AnkiConnectResponse<T> = ureq::post(url)
        .timeout(std::time::Duration::from_secs(15))
        .send_json(body)
        .map_err(|e| format!("{action}: {e}"))?
        .into_json()
        .map_err(|e| format!("{action}: bad response: {e}"))?;
    resp.into_result().map_err(|e| format!("{action}: {e}"))
}

/// Like [`call`] but for actions whose `result` is `null` (e.g.
/// `updateModelStyling`/`updateModelTemplates`): success is the absence of an
/// `error` ([`call`] would reject the null result as `MissingResult`).
fn call_unit(
    url: &str,
    action: &str,
    params: serde_json::Value,
) -> Result<(), String> {
    let body =
        serde_json::json!({ "action": action, "version": 6, "params": params });
    let resp: AnkiConnectResponse<serde_json::Value> = ureq::post(url)
        .timeout(std::time::Duration::from_secs(15))
        .send_json(body)
        .map_err(|e| format!("{action}: {e}"))?
        .into_json()
        .map_err(|e| format!("{action}: bad response: {e}"))?;
    match resp.error {
        Some(e) => Err(format!("{action}: {e}")),
        None => Ok(()),
    }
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

const SAVI_MODEL_CSS: &str = r#"
.card { font-family: "Hiragino Mincho ProN", "Yu Mincho", serif;
        font-size: 19px;
        text-align: center; background: #202020; color: #F0EDE8; padding: 18px;
        line-height: 1.75; }
.sentence-front { font-size: 24px; line-height: 1.85; }
.word { font-size: 40px; margin-bottom: 6px; }
.reading { font-size: 22px; color: #D9BE7C; margin-bottom: 6px; }
.pitch { font-size: 14px; color: #BDB7AE; margin-bottom: 6px; }
.savi-shot { display: block; max-width: 100%; border-radius: 8px;
             margin: 10px auto; }
.savi-audio { margin: 8px 0; }
hr { border: none; border-top: 1px solid #3A3A3A; margin: 14px 0; }
.section { text-align: left; margin-bottom: 16px; }
.section-title { font-size: 13px; color: #BDB7AE; margin-bottom: 8px;
                 font-family: sans-serif; text-transform: uppercase;
                 letter-spacing: .05em; }
.sense { margin-bottom: 10px; }
.pos { display: block; font-size: 12px; color: #BDB7AE;
       font-family: sans-serif; margin-bottom: 3px; }
.gloss { display: block; font-size: 17px; color: #F0EDE8; }
.kanji-block { display: flex; align-items: baseline; gap: 8px;
               margin-bottom: 10px;
               padding: 10px 12px; background: #262626; border-radius: 10px;
               flex-wrap: wrap; }
.kanji-char { font-size: 30px; color: #F0EDE8; min-width: 36px; }
.kanji-meaning { font-size: 15px; color: #D0CBC2; flex: 1; }
.kanji-story { width: 100%; margin-left: 44px; font-size: 14px; color: #D0CBC2;
               text-align: left; line-height: 1.55; margin-top: 6px; }
.kanji-story-src { display: inline-block; font-size: 11px; color: #D9BE7C;
                   font-family: sans-serif; text-transform: uppercase;
                   letter-spacing: .04em;
                   margin-right: 6px; opacity: .9; }
.kanji-readings { width: 100%; margin-left: 44px; margin-top: 6px;
                  display: flex; flex-direction: column; gap: 5px; }
.kanji-reading-row { display: flex; align-items: flex-start; gap: 8px; }
.kanji-reading-label { flex: 0 0 auto; min-width: 22px; font-size: 14px;
                       color: #BDB7AE;
                       font-family: "Hiragino Mincho ProN", "Yu Mincho", serif;
                       padding-top: 3px; }
.kanji-reading-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.kanji-reading-chip { font-family: sans-serif; font-size: 15px; color: #F0EDE8;
                      background: #303030; padding: 2px 9px;
                      border-radius: 6px; }
.kanji-comp { width: 100%; margin-left: 44px; font-size: 14px; color: #AEB6C2;
              margin-top: 4px; }
.kanji-examples { width: 100%; margin-left: 44px; font-size: 14px;
                  color: #C8CED8; margin-top: 4px; }
.meaning-text { font-size: 17px; color: #F0EDE8; margin-bottom: 6px; }
.metaphor { font-size: 14px; color: #D0CBC2; font-style: italic; }
.example { margin-bottom: 12px; }
.example-jp { font-size: 18px; }
.example-reading { font-size: 13px; color: #BDB7AE; }
.example-en { font-size: 15px; color: #D0CBC2; }
.related { font-size: 16px; margin-bottom: 5px; }
.related-word { color: #D9BE7C; }
.interesting { font-size: 15px; color: #D0CBC2; font-style: italic; }
.furigana { font-size: 21px; line-height: 2.3; text-align: left; }
.furigana rt { font-size: 12px; color: #D9BE7C; }
.furigana-target { color: #D9BE7C; font-weight: bold; }
.ctx-translation { font-size: 16px; color: #D0CBC2; margin-bottom: 6px;
                   font-style: italic; }
.ctx-block { margin-top: 12px; }
.ctx-label { display: block; font-size: 12px; color: #D9BE7C;
             font-family: sans-serif;
             text-transform: uppercase; letter-spacing: .05em;
             margin-bottom: 3px; }
.ctx-meaning { font-size: 15px; color: #D0CBC2; border-left: 2px solid #D9BE7C;
               padding-left: 11px; margin-top: 4px; }
"#;

/// Create `deck` if it doesn't exist. AnkiConnect's `createDeck` is
/// idempotent — it returns the deck id whether or not the deck already
/// existed, so this is safe to call on every mine.
pub fn create_deck(url: &str, deck: &str) -> Result<(), String> {
    let _id: i64 =
        call(url, "createDeck", serde_json::json!({ "deck": deck }))?;
    Ok(())
}

/// Ensure the [`SAVI_MODEL`] note type exists. `createModel` errors if the
/// model is already present, so we check `modelNames` first and only create
/// it on first run.
pub fn ensure_savi_model(url: &str) -> Result<(), String> {
    let models: Vec<String> = call(url, "modelNames", serde_json::json!({}))?;
    if !models.iter().any(|m| m == SAVI_MODEL) {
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
                    "Back": "{{Front}}<hr>{{Back}}"
                }]
            }),
        )?;
        return Ok(());
    }
    // Model exists — keep its template + styling in sync so card-format
    // upgrades reach existing notes (both actions return null → call_unit).
    call_unit(
        url,
        "updateModelTemplates",
        serde_json::json!({
            "model": {
                "name": SAVI_MODEL,
                "templates": { "Recognition": { "Front": "{{Front}}",
                     "Back": "{{Front}}<hr>{{Back}}" } }
            }
        }),
    )?;
    call_unit(
        url,
        "updateModelStyling",
        serde_json::json!({ "model": { "name": SAVI_MODEL,
             "css": SAVI_MODEL_CSS } }),
    )
}

/// Store a media file by ABSOLUTE PATH. The daemon and AnkiConnect run on the
/// same machine, so we hand Anki the path and skip base64 entirely (Anki
/// copies it into its media folder synchronously). Returns the stored
/// filename. `deleteExisting: true` makes re-mining the same line idempotent.
pub fn store_media_file(
    url: &str,
    filename: &str,
    abs_path: &str,
) -> Result<String, String> {
    call(
        url,
        "storeMediaFile",
        serde_json::json!({ "filename": filename,
             "path": abs_path,
             "deleteExisting": true }),
    )
}

/// Store a media file from base64 `data` (the screenshot the extension
/// captures — no temp file, no decode). Returns the stored filename.
pub fn store_media_file_data(
    url: &str,
    filename: &str,
    base64: &str,
) -> Result<String, String> {
    call(
        url,
        "storeMediaFile",
        serde_json::json!({ "filename": filename,
             "data": base64,
             "deleteExisting": true }),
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
pub fn fetch_deck(
    url: &str,
    deck: &str,
) -> Result<(Vec<NoteInfo>, Vec<CardInfo>), String> {
    let escaped = deck.replace('"', "\\\"");
    fetch_query(url, &format!("deck:\"{escaped}\""))
}

/// Read the complete Anki collection without modifying it. The returned data
/// is reduced to compact study evidence by the daemon before anything is sent
/// to Savi cloud.
pub fn fetch_collection(
    url: &str,
) -> Result<(Vec<NoteInfo>, Vec<CardInfo>), String> {
    fetch_query(url, "deck:*")
}

fn fetch_query(
    url: &str,
    query: &str,
) -> Result<(Vec<NoteInfo>, Vec<CardInfo>), String> {
    let note_ids: Vec<i64> =
        call(url, "findNotes", serde_json::json!({ "query": query }))?;

    let mut notes: Vec<NoteInfo> = Vec::with_capacity(note_ids.len());
    for chunk in note_ids.chunks(CHUNK) {
        let resp: NotesInfoResponse = ureq::post(url)
            .send_json(serde_json::json!({
                "action": "notesInfo",
                     "version": 6,
                 "params": { "notes": chunk }
            }))
            .map_err(|e| format!("notesInfo: {e}"))?
            .into_json()
            .map_err(|e| format!("notesInfo: bad response: {e}"))?;
        notes
            .extend(resp.into_result().map_err(|e| format!("notesInfo: {e}"))?);
    }

    let card_ids: Vec<i64> =
        notes.iter().flat_map(|n| n.cards.iter().copied()).collect();
    let mut cards: Vec<CardInfo> = Vec::with_capacity(card_ids.len());
    for chunk in card_ids.chunks(CHUNK) {
        let resp: CardsInfoResponse = ureq::post(url)
            .send_json(serde_json::json!({
                "action": "cardsInfo",
                     "version": 6,
                 "params": { "cards": chunk }
            }))
            .map_err(|e| format!("cardsInfo: {e}"))?
            .into_json()
            .map_err(|e| format!("cardsInfo: bad response: {e}"))?;
        cards
            .extend(resp.into_result().map_err(|e| format!("cardsInfo: {e}"))?);
    }

    Ok((notes, cards))
}

/// Stable target tag is a safe ASCII identifier, never an interpolated user
/// query.
pub fn find_target_note(url: &str, tag: &str) -> Result<Option<i64>, String> {
    if !tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("invalid target tag".into());
    }
    let notes: Vec<i64> = call(
        url,
        "findNotes",
        serde_json::json!({"query":format!("tag:{tag}")}),
    )?;
    Ok(notes.first().copied())
}

/// Read an exact Savi note and its referenced local media. No Anki mutations.
/// Restrict the query to this sentence instead of copying the whole collection.
pub fn saved_review_card(
    url: &str,
    sentence: &str,
    term: &str,
    episode_id: &str,
) -> Option<serde_json::Value> {
    let escaped = term.replace('\\', "\\\\").replace('"', "\\\"");
    let ids: Vec<i64> = call(
        url,
        "findNotes",
        serde_json::json!({"query":format!("note:savi \"Back:*{escaped}*\"")}),
    )
    .ok()?;
    if ids.is_empty() {
        return None;
    }
    let first: Vec<i64> = ids.into_iter().take(50).collect();
    let notes: Vec<NoteInfo> =
        call(url, "notesInfo", serde_json::json!({ "notes": first })).ok()?;
    let norm = |s: &str| {
        crate::anki::clean_field(s)
            .split_whitespace()
            .collect::<String>()
    };
    for note in notes {
        let (Some(front), Some(back)) =
            (note.fields.get("Front"), note.fields.get("Back"))
        else {
            continue;
        };
        let (front, back) = (&front.value, &back.value);
        let word = back
            .split("class=\"word\">")
            .nth(1)
            .and_then(|s| s.split("</div>").next())
            .unwrap_or("");
        if norm(front) != norm(sentence) || norm(word) != norm(term) {
            continue;
        }
        // Repeated dialogue can occur in different shows. Media provenance must
        // identify this episode before reusing scene-specific explanations.
        let stem = format!("savi_{}_", crate::capture::safe(episode_id));
        if !back.contains(&stem)
            && episode_id != format!("anki:{}", note.note_id)
        {
            continue;
        }
        let mut media = serde_json::Map::new();
        let images = back
            .split("src=\"")
            .skip(1)
            .filter_map(|s| s.split('"').next());
        let audio = back
            .split("[sound:")
            .skip(1)
            .filter_map(|s| s.split(']').next());
        for filename in images.chain(audio).take(2) {
            if !filename
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
                || filename.contains("..")
                || !filename.starts_with("savi_")
            {
                continue;
            }
            let mime = if filename.ends_with(".jpg") {
                "image/jpeg"
            } else if filename.ends_with(".png") {
                "image/png"
            } else if filename.ends_with(".m4a") {
                "audio/mp4"
            } else {
                continue;
            };
            if let Some(data) = small_media_file(url, filename) {
                media.insert(
                    filename.into(),
                    format!("data:{mime};base64,{data}").into(),
                );
            }
        }
        return Some(serde_json::json!({"html":back,
                "source":"anki",
                "enriched":true,
                "media":media}));
    }
    None
}

// Cap before deserialization: an oversized note attachment must not allocate
// its entire base64 representation in the Savi process.
fn small_media_file(url: &str, filename: &str) -> Option<String> {
    use std::io::Read;
    let response = ureq::post(url)
        .timeout(std::time::Duration::from_secs(10))
        .send_json(serde_json::json!({"action":"retrieveMediaFile",
            "version":6,
            "params":{"filename":filename}}))
        .ok()?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(4_004_097)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 4_004_096 {
        return None;
    }
    let response: AnkiConnectResponse<String> =
        serde_json::from_slice(&bytes).ok()?;
    response.into_result().ok().filter(|s| s.len() <= 4_000_000)
}
