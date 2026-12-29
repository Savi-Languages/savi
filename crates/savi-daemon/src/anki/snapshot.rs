use super::*;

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
