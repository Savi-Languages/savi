use super::*;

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
pub(super) fn note_interval_days_indexed(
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
