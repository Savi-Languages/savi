use super::*;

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
