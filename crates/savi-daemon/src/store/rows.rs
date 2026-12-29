use super::*;

/// Column order: `id, lang, surface, reading, pos, source, encounter_context,
/// gloss, hover_dwell_ms, occurred_at_ms, created_at_ms`. Every encounter
/// SELECT must match.
pub(super) fn row_to_encounter(
    row: &rusqlite::Row,
) -> rusqlite::Result<TokenEncounter> {
    let context_str: String = row.get(6)?;
    Ok(TokenEncounter {
        id: row.get(0)?,
        lang: row.get(1)?,
        surface: row.get(2)?,
        reading: row.get(3)?,
        pos: row.get(4)?,
        source: row.get(5)?,
        // Unknown strings (a future kind read by an old build) degrade to bare
        // rather than failing the whole projection read.
        encounter_context: savi_core::encounter::EncounterContext::parse(
            &context_str,
        )
        .unwrap_or_default(),
        gloss: row.get(7)?,
        hover_dwell_ms: row.get(8)?,
        occurred_at_ms: row.get(9)?,
        created_at_ms: row.get(10)?,
    })
}

/// Column order: `id, kind, lang, source, engaged_ms, started_at_ms,
/// ended_at_ms, tz_offset_min, speaking_ms, spoken_token_count, gloss_mode,
/// created_at_ms`. Every session SELECT must match.
pub(super) fn row_to_session(
    row: &rusqlite::Row,
) -> rusqlite::Result<EngagementSession> {
    let kind_str: String = row.get(1)?;
    let gloss_str: Option<String> = row.get(10)?;
    Ok(EngagementSession {
        id: row.get(0)?,
        // An unknown kind (a row written by a newer build) degrades to the
        // shallowest bucket rather than failing the whole outbox drain — a
        // stuck drain would block every other stream too.
        kind: ActivityKind::parse(&kind_str).unwrap_or(ActivityKind::Ambient),
        lang: row.get(2)?,
        source: row.get(3)?,
        engaged_ms: row.get(4)?,
        started_at_ms: row.get(5)?,
        ended_at_ms: row.get(6)?,
        tz_offset_min: row.get(7)?,
        speaking_ms: row.get(8)?,
        spoken_token_count: row.get(9)?,
        // Same posture as `kind`: an unknown mode degrades, never wedges.
        gloss_mode: gloss_str
            .as_deref()
            .and_then(savi_core::engagement::GlossMode::parse),
        created_at_ms: row.get(11)?,
    })
}

/// Column order: `id, kind, lang, lemma, pos, source, interval_days,
/// occurred_at_ms, created_at_ms`. Every action SELECT must match.
pub(super) fn row_to_action(
    row: &rusqlite::Row,
) -> rusqlite::Result<LearningAction> {
    let kind_str: String = row.get(1)?;
    let kind = ActionKind::parse(&kind_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            1,
            rusqlite::types::Type::Text,
            format!("unknown action kind: {kind_str}").into(),
        )
    })?;
    Ok(LearningAction {
        id: row.get(0)?,
        kind,
        lang: row.get(2)?,
        lemma: row.get(3)?,
        pos: row.get(4)?,
        source: row.get(5)?,
        interval_days: row.get(6)?,
        occurred_at_ms: row.get(7)?,
        created_at_ms: row.get(8)?,
    })
}
