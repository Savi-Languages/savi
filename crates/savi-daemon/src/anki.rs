//! Anki seed import: AnkiConnect JSON in → `anki_seed` `WordEvent`s out.
//!
//! Milestone 1 step 2 (design doc: khalifaibrahim-main-design-20260610): seed
//! the bucket projections from the user's existing Anki collection so that
//! already-studied words land in Known/WordBox instead of polluting the
//! synthesis report as "new".
//!
//! savi-core stays HTTP-free: this module never talks to AnkiConnect. The
//! daemon fetches `notesInfo`/`cardsInfo` JSON over HTTP and feeds the parsed
//! payloads through the pure pipeline here:
//!
//! ```text
//! deserialize → clean word field → skip empties/sentences → lemmatize
//!   → aggregate per-note interval (max over non-suspended cards)
//!   → dedup per lemma (highest interval wins) → WordEvent::anki_seed
//!   → EventStore::insert_word_event
//! ```
//!
//! Re-run semantics (by design): every import run emits FRESH event UUIDs.
//! Cards that matured since the last import flow in as new evidence, and the
//! projection's "latest explicit evidence wins" rule (`vocab::classify`)
//! promotes the lemma to Known. Store-level idempotency (`INSERT OR IGNORE`
//! on the event id) only guards against replaying the *same* outcome, e.g. a
//! retry after a crash mid-apply.

use std::collections::HashMap;

use crate::store::EventStore;
use savi_core::vocab::WordEvent;

// ── AnkiConnect v6 response shapes ───────────────────────────────────────

/// `queue` value marking a suspended card. Other values: 0 = new,
/// 1 = learning, 2 = review, 3 = day-learn — all of those count as active.
pub const QUEUE_SUSPENDED: i64 = -1;

/// The AnkiConnect v6 envelope: exactly one of `result`/`error` is set.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct AnkiConnectResponse<T> {
    pub result: Option<T>,
    pub error: Option<String>,
}

/// Failures surfaced by the AnkiConnect envelope itself (not by HTTP — the
/// daemon owns transport errors).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AnkiConnectError {
    /// AnkiConnect ran the action and reported a failure (e.g. unknown deck).
    #[error("ankiconnect error: {0}")]
    Api(String),
    /// Neither `result` nor `error` was present — malformed envelope.
    #[error("ankiconnect response had neither result nor error")]
    MissingResult,
}

impl<T> AnkiConnectResponse<T> {
    /// Unwrap the envelope: `error` (if set) wins, then `result` is required.
    pub fn into_result(self) -> Result<T, AnkiConnectError> {
        if let Some(msg) = self.error {
            return Err(AnkiConnectError::Api(msg));
        }
        self.result.ok_or(AnkiConnectError::MissingResult)
    }
}

pub type NotesInfoResponse = AnkiConnectResponse<Vec<NoteInfo>>;
pub type CardsInfoResponse = AnkiConnectResponse<Vec<CardInfo>>;

/// One element of a `notesInfo` result.
///
/// Every field is `#[serde(default)]` on purpose: AnkiConnect returns an
/// empty object `{}` for notes deleted between `findNotes` and `notesInfo`.
/// Defaulting lets such placeholders deserialize and flow through the
/// `skipped_empty` path instead of failing the whole import.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    #[serde(default)]
    pub note_id: i64,
    #[serde(default)]
    pub model_name: String,
    /// Field name → content, e.g. `"Word" → { value, order }`.
    #[serde(default)]
    pub fields: HashMap<String, NoteField>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Card ids belonging to this note; joined against `CardInfo::card_id`.
    #[serde(default)]
    pub cards: Vec<i64>,
}

/// One named field of a note.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteField {
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub order: i64,
}

/// One element of a `cardsInfo` result (only the fields the import needs;
/// serde ignores the rest of AnkiConnect's payload).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInfo {
    #[serde(default)]
    pub card_id: i64,
    /// Owning note id (mirror of `NoteInfo::cards`).
    #[serde(default)]
    pub note: i64,
    /// Interval in DAYS for review cards. Anki stores learning-step
    /// intervals as NEGATIVE seconds — the import clamps negatives to 0.
    #[serde(default)]
    pub interval: i64,
    /// Scheduler queue; see [`QUEUE_SUSPENDED`].
    #[serde(default)]
    pub queue: i64,
    /// Number of completed reviews. Used by the read-only knowledge export;
    /// older fixtures omit it and deserialize as zero.
    #[serde(default)]
    pub reps: i64,
}

/// One compact piece of Anki evidence sent to the cloud selector. A sentence
/// remains a sentence: this never expands a prompt into claims about all of
/// its component words.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeEntry {
    pub text: String,
    pub method: String,
    pub interval_days: i64,
    pub suspended: bool,
    pub reviewed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSnapshot {
    pub lang: String,
    pub observed_at_ms: i64,
    pub entries: Vec<KnowledgeEntry>,
    pub truncated: bool,
}

// ── Import configuration & outcome ───────────────────────────────────────

/// What to import: the caller (UI → daemon) picks the deck and which note
/// field holds the word. Field names vary per note type, so this is
/// per-deck user configuration, not something savi can guess.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSpec {
    /// BCP-47-ish language code stamped onto the emitted events, e.g. "ja".
    pub lang: String,
    /// Deck name; recorded as event source `anki:<deck>`.
    pub deck: String,
    /// Note field that holds the word, e.g. "Word" or "Expression".
    pub word_field: String,
    /// Sentence-aware mode: seed EVERY content lemma in the field (after
    /// stripping readings), not just the first — for sentence-mining decks
    /// whose card value is a full clause the user knows, so each known word in
    /// it lands in the bucket DB. Default (`false`) keeps the strict
    /// one-word-per-card behavior.
    #[serde(default)]
    pub seed_all_words: bool,
}

/// Per-run import accounting, surfaced to the user after an import.
///
/// Invariant (strict/word mode): `total_notes == imported + skipped_empty +
/// skipped_sentence + deduped`. In sentence-aware mode (`seedAllWords`),
/// `imported` counts lemma-events — one note can contribute several — so the
/// invariant does not hold; `skipped_sentence` then counts notes with no
/// content words.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub total_notes: usize,
    /// Events emitted (= unique lemmas that survived cleaning + dedup).
    pub imported: usize,
    /// Notes whose word field was missing or cleaned down to nothing.
    pub skipped_empty: usize,
    /// Notes whose word field looks like a full sentence (sentence-mining
    /// cards): skipping beats importing a "lemma" that is a whole clause.
    pub skipped_sentence: usize,
    /// Notes folded into another note's event because they produced the
    /// same lemma (the highest interval was kept).
    pub deduped: usize,
}

/// Events ready for [`apply_seed`] plus the human-facing report.
#[derive(Debug, Clone)]
pub struct ImportOutcome {
    pub events: Vec<WordEvent>,
    pub report: ImportReport,
}

// ── Field cleaning ───────────────────────────────────────────────────────

/// Normalize a raw Anki field down to the bare word.
///
/// Order matters and is fixed:
/// 1. strip HTML tags (`<b>`, `<img …>`, `<br>`, …),
/// 2. decode the common entities (`&amp;` last, so `&amp;lt;` → `&lt;`
///    stays literal text exactly as Anki renders it),
/// 3. strip square-bracket groups — Anki uses them for furigana ruby
///    (`漢字[かんじ]` → `漢字`) and `[sound:…]` tags; the ASCII space Anki
///    inserts before a ruby base segment (` 漢字[かんじ]`) is removed with
///    its bracket,
/// 4. trim surrounding whitespace, including full-width U+3000 and NBSP.
pub fn clean_field(raw: &str) -> String {
    let no_tags = strip_html_tags(raw);
    let decoded = decode_entities(&no_tags);
    let no_brackets = strip_bracket_groups(&decoded);
    strip_paren_groups(&no_brackets).trim().to_string()
}

/// Drop `(…)` and `（…）` groups — mining decks put the reading (or a gloss)
/// in parentheses after the word or sentence (`店を出た (みせ を で た)`).
/// Mirrors [`strip_bracket_groups`]; handles both ASCII and full-width parens,
/// nesting, and an unclosed `(` (drops the remainder).
fn strip_paren_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0u32;
    for c in s.chars() {
        match c {
            '(' | '（' => depth += 1,
            ')' | '）' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// Drop `<…>` spans. An unclosed `<` drops the remainder — for word fields
/// that is always a broken tag remnant, never prose.
fn strip_html_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

fn highlighted_html_targets(raw: &str) -> Vec<String> {
    let mut targets = Vec::new();
    for (open, close) in [("<b", "</b>"), ("<strong", "</strong>")] {
        let mut rest = raw;
        while let Some(start) = rest.to_ascii_lowercase().find(open) {
            let tag = &rest[start + open.len()..];
            if !tag.starts_with('>')
                && !tag.chars().next().is_some_and(char::is_whitespace)
            {
                let next = tag
                    .char_indices()
                    .nth(1)
                    .map_or(tag.len(), |(index, _)| index);
                rest = &tag[next..];
                continue;
            }
            let Some(tag_end) = tag.find('>') else { break };
            let after = &tag[tag_end + 1..];
            let Some(end) = after.to_ascii_lowercase().find(close) else {
                break;
            };
            let target = clean_field(&after[..end]);
            if !target.is_empty() {
                targets.push(target);
            }
            rest = &after[end + close.len()..];
        }
    }
    targets
}

fn cloze_targets(raw: &str) -> Vec<String> {
    let mut targets = Vec::new();
    let mut rest = raw;
    while let Some(start) = rest.find("{{c") {
        let candidate = &rest[start + 3..];
        let Some(marker) = candidate.find("::") else {
            break;
        };
        if !candidate[..marker].chars().all(|c| c.is_ascii_digit()) {
            rest = candidate;
            continue;
        }
        let value = &candidate[marker + 2..];
        let Some(end) = value.find("}}") else { break };
        let raw_target = value[..end].split("::").next().unwrap_or("");
        let target = clean_field(raw_target);
        if !target.is_empty() {
            targets.push(target);
        }
        rest = &value[end + 2..];
    }
    targets
}

fn field_candidates(
    note: &NoteInfo,
    reportable: &impl Fn(&str) -> Vec<String>,
) -> Vec<(String, String)> {
    const PREFERRED: [&str; 9] = [
        "expression",
        "word",
        "vocabulary",
        "target word",
        "headword",
        "front",
        "sentence",
        "text",
        "back",
    ];
    for name in PREFERRED {
        let Some(raw) = note
            .fields
            .iter()
            .find(|(field, _)| field.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.value.as_str())
        else {
            continue;
        };
        let mut highlighted = highlighted_html_targets(raw);
        highlighted.extend(cloze_targets(raw));
        highlighted.retain(|text| {
            text.chars().count() <= 500 && !reportable(text).is_empty()
        });
        highlighted.sort();
        highlighted.dedup();
        if !highlighted.is_empty() {
            return highlighted
                .into_iter()
                .map(|text| (text, "highlighted target".to_string()))
                .collect();
        }
        let whole = clean_field(raw);
        if !whole.is_empty()
            && whole.chars().count() <= 500
            && !reportable(&whole).is_empty()
        {
            let method = if matches!(
                name,
                "expression"
                    | "word"
                    | "vocabulary"
                    | "target word"
                    | "headword"
            ) {
                "explicit expression"
            } else {
                "whole card prompt"
            };
            return vec![(whole, method.to_string())];
        }
    }
    Vec::new()
}

/// Build the compact, read-only evidence snapshot used by watching review.
/// `reportable` is the language analyzer gate: English-only glosses and media
/// fields never enter a Japanese snapshot.
pub fn build_knowledge_snapshot(
    lang: &str,
    observed_at_ms: i64,
    notes: &[NoteInfo],
    cards: &[CardInfo],
    reportable: impl Fn(&str) -> Vec<String>,
) -> KnowledgeSnapshot {
    const MAX_ENTRIES: usize = 10_000;
    const MAX_SERIALIZED_ENTRY_BYTES: usize = 1_400_000;
    let by_id: HashMap<i64, &CardInfo> =
        cards.iter().map(|card| (card.card_id, card)).collect();
    let mut by_text: HashMap<String, KnowledgeEntry> = HashMap::new();

    for note in notes {
        let note_cards: Vec<_> = note
            .cards
            .iter()
            .filter_map(|id| by_id.get(id).copied())
            .collect();
        if note_cards.is_empty() {
            continue;
        }
        let active: Vec<_> = note_cards
            .iter()
            .copied()
            .filter(|card| card.queue != QUEUE_SUSPENDED)
            .collect();
        let source = if active.is_empty() {
            &note_cards
        } else {
            &active
        };
        let Some(best) = source.iter().copied().max_by_key(|card| {
            (card.reps > 0 && card.interval > 0, card.interval.max(0))
        }) else {
            continue;
        };

        for (text, method) in field_candidates(note, &reportable) {
            let entry = KnowledgeEntry {
                text: text.clone(),
                method,
                interval_days: best.interval.max(0),
                suspended: active.is_empty(),
                reviewed: best.reps > 0 && best.interval > 0,
            };
            let replace = by_text.get(&text).is_none_or(|old| {
                (entry.reviewed, !entry.suspended, entry.interval_days)
                    > (old.reviewed, !old.suspended, old.interval_days)
            });
            if replace {
                by_text.insert(text, entry);
            }
        }
    }

    let mut candidates: Vec<_> = by_text.into_values().collect();
    candidates.sort_by(|a, b| {
        (b.reviewed, !b.suspended, b.interval_days)
            .cmp(&(a.reviewed, !a.suspended, a.interval_days))
            .then_with(|| a.text.cmp(&b.text))
    });
    let candidate_count = candidates.len();
    let mut serialized_bytes = 0usize;
    let mut entries = Vec::new();
    for entry in candidates {
        let entry_bytes =
            serde_json::to_vec(&entry).map_or(0, |json| json.len() + 1);
        if entries.len() == MAX_ENTRIES
            || serialized_bytes + entry_bytes > MAX_SERIALIZED_ENTRY_BYTES
        {
            break;
        }
        serialized_bytes += entry_bytes;
        entries.push(entry);
    }
    let truncated = entries.len() < candidate_count;
    KnowledgeSnapshot {
        lang: lang.into(),
        observed_at_ms,
        entries,
        truncated,
    }
}

/// Decode the entities Anki fields actually contain. `&amp;` goes LAST so
/// double-escaped text (`&amp;lt;`) decodes one level, like a browser.
/// `&nbsp;` becomes a plain space so the final trim can eat it.
fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// Drop every `[…]` group — Anki uses square brackets for furigana readings
/// and `[sound:…]` tags; literal brackets in a word field are vanishingly
/// rare. When a group annotated a non-empty base segment that was preceded
/// by an ASCII space (Anki's ruby separator, as in `日本[にほん] 語[ご]`),
/// that space is removed with it. A space before a base-less group (e.g.
/// `黙秘 [sound:…]`) is NOT a separator and is left for the final trim.
fn strip_bracket_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    // Byte offset in `out` of the most recent space, while it is still a
    // candidate ruby separator; chars emitted since it form the base segment.
    let mut sep_space: Option<usize> = None;
    let mut base_chars_since_sep = 0usize;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            '[' => {
                // Skip the bracket content (an unclosed `[` drops the rest).
                for c2 in chars.by_ref() {
                    if c2 == ']' {
                        break;
                    }
                }
                if base_chars_since_sep > 0 {
                    if let Some(pos) = sep_space {
                        out.remove(pos);
                    }
                }
                sep_space = None;
                base_chars_since_sep = 0;
            }
            ' ' => {
                sep_space = Some(out.len());
                base_chars_since_sep = 0;
                out.push(' ');
            }
            _ => {
                out.push(c);
                base_chars_since_sep += 1;
            }
        }
    }
    out
}

// ── Sentence detection ───────────────────────────────────────────────────

/// Heuristic gate for sentence-mining cards, run on CLEANED text.
///
/// Deliberately simple and aggressive (skipping a borderline note costs one
/// row in the import report; importing a sentence as a "lemma" pollutes the
/// word DB): a note looks like a sentence when it contains a sentence-ending
/// punctuation mark (。．.!？?！) anywhere, OR is longer than 12 chars.
pub fn looks_like_sentence(cleaned: &str) -> bool {
    const SENTENCE_ENDERS: [char; 7] = ['。', '．', '.', '!', '？', '?', '！'];
    cleaned.contains(SENTENCE_ENDERS) || cleaned.chars().count() > 12
}

// ── Per-note knowledge aggregation ───────────────────────────────────────

/// Knowledge signal for one note: max interval (days) across its
/// NON-suspended cards. Suspended-only (or card-less) notes aggregate to 0
/// — per the design's bucket table they still seed the word box, they just
/// carry no maturity. Negative (learning-step seconds) intervals clamp to 0.
/// Cards referenced by the note but absent from `cards` are ignored.
pub fn note_interval_days(note: &NoteInfo, cards: &[CardInfo]) -> i64 {
    let by_id: HashMap<i64, &CardInfo> =
        cards.iter().map(|c| (c.card_id, c)).collect();
    note_interval_days_indexed(note, &by_id)
}

/// Map-based variant so [`build_seed_events`] indexes the cards once.
fn note_interval_days_indexed(
    note: &NoteInfo,
    by_id: &HashMap<i64, &CardInfo>,
) -> i64 {
    note.cards
        .iter()
        .filter_map(|id| by_id.get(id))
        .filter(|c| c.queue != QUEUE_SUSPENDED)
        .map(|c| c.interval.max(0))
        .max()
        .unwrap_or(0)
}

// ── Pipeline ─────────────────────────────────────────────────────────────

/// Pure import pipeline: notes + cards in, deduplicated seed events +
/// report out. No I/O.
///
/// `lemmatize` is the per-language analyzer hook returning the content lemmas
/// of the text in order; in strict mode an empty result falls back to the
/// cleaned surface form (identity), which keeps this module decoupled from the
/// analyzer choice — the daemon passes the real one.
///
/// Dedup rationale: one import run is one snapshot of the collection.
/// Emitting two `anki_seed` events for the same lemma in a single run would
/// be same-timestamp conflicting evidence, and the resulting bucket would
/// hinge on the projection's tie-break instead of user intent. Keeping the
/// HIGHEST interval keeps the strongest knowledge signal (e.g. a vocab-deck
/// note and a sentence-mining note for the same word).
pub fn build_seed_events(
    spec: &ImportSpec,
    notes: &[NoteInfo],
    cards: &[CardInfo],
    lemmatize: impl Fn(&str) -> Vec<String>,
) -> ImportOutcome {
    let by_id: HashMap<i64, &CardInfo> =
        cards.iter().map(|c| (c.card_id, c)).collect();
    let mut events: Vec<WordEvent> = Vec::new();
    // lemma → index into `events`, preserving first-seen order.
    let mut index_by_lemma: HashMap<String, usize> = HashMap::new();
    let mut report = ImportReport {
        total_notes: notes.len(),
        ..ImportReport::default()
    };

    for note in notes {
        let raw = note
            .fields
            .get(&spec.word_field)
            .map_or("", |f| f.value.as_str());
        let cleaned = clean_field(raw);
        if cleaned.is_empty() {
            report.skipped_empty += 1;
            continue;
        }

        // Which lemmas this note seeds.
        let lemmas: Vec<String> = if spec.seed_all_words {
            // Sentence-aware: every content lemma. A note with no content words
            // (e.g. an English-only card in a mixed deck) seeds nothing.
            let ls = lemmatize(&cleaned);
            if ls.is_empty() {
                report.skipped_sentence += 1;
                continue;
            }
            ls
        } else {
            // Strict one-word-per-card: skip anything sentence-shaped, else the
            // first lemma (or the cleaned surface if the analyzer gave none).
            if looks_like_sentence(&cleaned) {
                report.skipped_sentence += 1;
                continue;
            }
            vec![lemmatize(&cleaned).into_iter().next().unwrap_or(cleaned)]
        };

        let interval = note_interval_days_indexed(note, &by_id);
        for lemma in lemmas {
            match index_by_lemma.get(&lemma) {
                Some(&i) => {
                    report.deduped += 1;
                    if interval > events[i].interval_days.unwrap_or(0) {
                        events[i].interval_days = Some(interval);
                    }
                }
                None => {
                    index_by_lemma.insert(lemma.clone(), events.len());
                    events.push(WordEvent::anki_seed(
                        &spec.lang, &lemma, interval, &spec.deck,
                    ));
                }
            }
        }
    }

    report.imported = events.len();
    ImportOutcome { events, report }
}

/// Insert seed events into the store; returns how many rows were actually
/// inserted. Replaying an already-applied outcome returns 0 — the store's
/// `INSERT OR IGNORE` on the event id makes the replay a no-op.
///
/// `insert_word_event` deliberately does not report whether the row was
/// new, so this counts by measuring `count_word_events` around each insert
/// (two extra indexed COUNTs per event — irrelevant at import scale, exact
/// under the store's single-writer usage).
///
/// NOTE: a FRESH import (re-running [`build_seed_events`]) emits new UUIDs
/// by design and will insert again — that is the maturation path, not a bug.
pub fn apply_seed(
    store: &EventStore,
    events: &[WordEvent],
) -> rusqlite::Result<u64> {
    let mut inserted = 0u64;
    for ev in events {
        let before = store.count_word_events(&ev.lang, &ev.lemma)?;
        store.insert_word_event(ev)?;
        let after = store.count_word_events(&ev.lang, &ev.lemma)?;
        inserted += after - before;
    }
    Ok(inserted)
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn clean_field_strips_html_tags_and_decodes_entities() {
        assert_eq!(clean_field("<b>承認</b>"), "承認");
        assert_eq!(clean_field("黙秘<img src=\"mokuhi.png\">"), "黙秘");
        assert_eq!(clean_field("A&amp;B"), "A&B");
        assert_eq!(clean_field("&quot;引用&#39;"), "\"引用'");
        assert_eq!(clean_field("&lt;3&gt;"), "<3>");
        // &amp; decodes LAST: double-escaped text stays literal.
        assert_eq!(clean_field("&amp;lt;"), "&lt;");
    }

    #[test]
    fn clean_field_strips_furigana_ruby_brackets() {
        assert_eq!(clean_field("漢字[かんじ]"), "漢字");
        // Anki's ruby-separator space before the base segment goes with it.
        assert_eq!(clean_field(" 漢字[かんじ]"), "漢字");
        assert_eq!(clean_field("日本[にほん] 語[ご]"), "日本語");
        assert_eq!(clean_field(" 取[と]り 締[し]まり"), "取り締まり");
    }

    #[test]
    fn clean_field_strips_paren_readings() {
        // Mining decks put the reading in parens after the word/sentence.
        assert_eq!(clean_field("店を出た (みせ を で た)"), "店を出た");
        assert_eq!(clean_field("挿入（そうにゅう）"), "挿入");
        // Unclosed paren drops the remainder.
        assert_eq!(clean_field("黙秘 (もくひ"), "黙秘");
        // Brackets AND parens both go.
        assert_eq!(clean_field("漢字[かんじ]（reading）"), "漢字");
    }

    #[test]
    fn clean_field_strips_sound_tags() {
        assert_eq!(clean_field("[sound:mokuhi.mp3]"), "");
        assert_eq!(clean_field("黙秘[もくひ][sound:mokuhi.mp3]"), "黙秘");
        // A space before a base-less bracket is not a ruby separator; it
        // falls to the final trim instead.
        assert_eq!(clean_field("黙秘 [sound:mokuhi.mp3]"), "黙秘");
    }

    #[test]
    fn clean_field_trims_ascii_fullwidth_and_nbsp_whitespace() {
        assert_eq!(clean_field("　取締役　"), "取締役");
        assert_eq!(clean_field("  弊社\t"), "弊社");
        assert_eq!(clean_field("黙秘&nbsp;"), "黙秘");
    }

    // ── looks_like_sentence ──────────────────────────────────────────────

    #[test]
    fn single_words_and_short_phrases_are_not_sentences() {
        assert!(!looks_like_sentence("黙秘"));
        assert!(!looks_like_sentence("取締役会"));
        assert!(!looks_like_sentence("取り締まり"));
        // Exactly 12 chars, no ender: still a (long) word/phrase.
        assert!(!looks_like_sentence("あいうえおかきくけこさし"));
        assert!(!looks_like_sentence(""));
    }

    #[test]
    fn sentence_enders_or_length_flag_sentences() {
        assert!(looks_like_sentence("容疑者は黙秘を続けています。"));
        // 13 chars, no ender — length alone trips the gate.
        assert!(looks_like_sentence("容疑者は黙秘を続けています"));
        assert!(looks_like_sentence("あいうえおかきくけこさしす"));
        // ASCII ender anywhere counts too.
        assert!(looks_like_sentence("It works."));
    }

    // ── Per-note aggregation ─────────────────────────────────────────────

    #[test]
    fn suspended_only_or_cardless_notes_aggregate_to_zero() {
        let n = note(1, "弊社", vec![10, 11]);
        let cards = [
            card(10, 1, 40, QUEUE_SUSPENDED),
            card(11, 1, 25, QUEUE_SUSPENDED),
        ];
        assert_eq!(note_interval_days(&n, &cards), 0);

        let cardless = note(2, "承認", Vec::new());
        assert_eq!(note_interval_days(&cardless, &cards), 0);
    }

    #[test]
    fn aggregation_takes_max_over_non_suspended_and_ignores_unknown_cards() {
        // Suspended 100d card must NOT win; card 999 is missing from the
        // cardsInfo slice and is ignored.
        let n = note(1, "承認", vec![10, 11, 12, 999]);
        let cards = [
            card(10, 1, 100, QUEUE_SUSPENDED),
            card(11, 1, 8, 2),
            card(12, 1, 3, 1),
        ];
        assert_eq!(note_interval_days(&n, &cards), 8);
    }

    #[test]
    fn negative_intervals_clamp_to_zero() {
        let n = note(1, "取り締まり", vec![10]);
        assert_eq!(note_interval_days(&n, &[card(10, 1, -600, 1)]), 0);

        let n2 = note(2, "承認", vec![10, 11]);
        assert_eq!(
            note_interval_days(&n2, &[card(10, 2, -600, 1), card(11, 2, 5, 2)]),
            5
        );
    }

    // ── build_seed_events ────────────────────────────────────────────────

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
        let outcome = build_seed_events(
            &ja_spec(),
            &parse_notes(),
            &parse_cards(),
            identity,
        );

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
        let outcome = build_seed_events(
            &ja_spec(),
            &parse_notes(),
            &parse_cards(),
            identity,
        );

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

        let first_id =
            &first.events.iter().find(|e| e.lemma == "黙秘").unwrap().id;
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

    #[test]
    fn knowledge_snapshot_prefers_highlighted_target() {
        let notes = [NoteInfo {
            note_id: 1,
            model_name: "Mining".into(),
            fields: HashMap::from([
                (
                    "Sentence".into(),
                    NoteField {
                        value:
                            "彼は<b class=\"target\">黙秘を続ける</b>つもりだ。"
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
                if text.chars().any(|c| ('\u{3040}'..='\u{9fff}').contains(&c))
                {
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
    fn knowledge_snapshot_uses_prompt_fallback_and_deduplicates_strongest_card()
    {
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

        let snapshot =
            build_knowledge_snapshot("ja", 99, &notes, &cards, |text| {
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
            build_knowledge_snapshot("ja", 1, &notes, &cards, |_| {
                vec!["x".into()]
            });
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
        let snapshot =
            build_knowledge_snapshot("ja", 1, &notes, &cards, |text| {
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
}
