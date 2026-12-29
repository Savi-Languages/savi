use super::{
    ActionKind, ActivityKind, ApiKeyRow, ChatSessionRow, DriveTokenRow,
    EngagementSession, Leaf, LearningAction, PgRow, PlaybackPositionRow,
    ReviewEvent, Row, ShowSimulationRow, TokenEncounter,
};

/// PostgreSQL DataRow frame estimate, excluding other protocol messages,
/// TLS and pooler overhead. This is NOT a Supabase billed-byte counter.
pub(super) fn data_row_bytes(rows: &[sqlx::postgres::PgRow]) -> usize {
    rows.iter()
        .map(|row| {
            7 + row.len() * 4
                + (0..row.len())
                    .map(|i| {
                        row.try_get_raw(i)
                            .ok()
                            .and_then(|v| v.as_bytes().ok().map(|b| b.len()))
                            .unwrap_or(0)
                    })
                    .sum::<usize>()
        })
        .sum()
}

pub(super) fn row_to_encounter(row: &PgRow) -> TokenEncounter {
    TokenEncounter {
        id: row.get("id"),
        lang: row.get("lang"),
        surface: row.get("surface"),
        reading: row.get("reading"),
        pos: row.get("pos"),
        source: row.get("source"),
        encounter_context: savi_core::encounter::EncounterContext::parse(
            row.get::<String, _>("encounter_context").as_str(),
        )
        .unwrap_or_default(),
        gloss: row.get("gloss"),
        hover_dwell_ms: row.get("hover_dwell_ms"),
        occurred_at_ms: row.get("occurred_at_ms"),
        created_at_ms: row.get("created_at_ms"),
    }
}

pub(super) fn row_to_review(row: &PgRow) -> ReviewEvent {
    ReviewEvent {
        id: row.get("id"),
        lang: row.get("lang"),
        lemma: row.get("lemma"),
        sense_key: row.get("sense_key"),
        gloss: row.get("gloss"),
        // Unknown direction strings (a future kind read by an old build)
        // degrade to comprehension rather than failing the read.
        direction: savi_core::review::Direction::parse(
            row.get::<String, _>("direction").as_str(),
        )
        .unwrap_or(savi_core::review::Direction::Comprehension),
        rating: row.get::<i16, _>("rating").clamp(1, 4) as u8,
        // NULL (every row predating SV-23) and any unrecognized value both
        // read as None — "we do not know how this was chosen", which is
        // distinct from "urgency" and must not collapse into it.
        selection: row
            .get::<Option<String>, _>("selection")
            .as_deref()
            .and_then(savi_core::review::Selection::parse),
        occurred_at_ms: row.get("occurred_at_ms"),
        created_at_ms: row.get("created_at_ms"),
    }
}

pub(super) fn row_to_session(row: &PgRow) -> EngagementSession {
    let kind: String = row.get("kind");
    let gloss: Option<String> = row.get("gloss_mode");
    EngagementSession {
        id: row.get("id"),
        // An unknown kind (a row written by a newer deploy) degrades to the
        // shallowest bucket rather than failing the whole stats read.
        kind: ActivityKind::parse(&kind).unwrap_or(ActivityKind::Ambient),
        lang: row.get("lang"),
        source: row.get("source"),
        engaged_ms: row.get("engaged_ms"),
        started_at_ms: row.get("started_at_ms"),
        ended_at_ms: row.get("ended_at_ms"),
        tz_offset_min: row.get("tz_offset_min"),
        speaking_ms: row.get("speaking_ms"),
        spoken_token_count: row.get("spoken_token_count"),
        // Same posture as `kind`: an unknown mode degrades, never fails.
        gloss_mode: gloss
            .as_deref()
            .and_then(savi_core::engagement::GlossMode::parse),
        created_at_ms: row.get("created_at_ms"),
    }
}

pub(super) fn row_to_action(row: &PgRow) -> LearningAction {
    let kind: String = row.get("kind");
    LearningAction {
        id: row.get("id"),
        kind: ActionKind::parse(&kind).unwrap_or(ActionKind::Flagged),
        lang: row.get("lang"),
        lemma: row.get("lemma"),
        pos: row.get("pos"),
        source: row.get("source"),
        interval_days: row.get("interval_days"),
        occurred_at_ms: row.get("occurred_at_ms"),
        created_at_ms: row.get("created_at_ms"),
    }
}

/// The `show_simulations` column list, shared by the list and get reads so
/// the two can't drift.
pub(super) const SIM_COLUMNS: &str =
    "id, lang, tmdb_id, media_type, season_number, \
 title, poster_url, \
     rating, episode_count, total_runtime_minutes, known_ratio, \
      gain_per_hour, gained_count, \
     seeded_count, words_per_minute, speaking_ms, token_count, \
      reviews_per_day, \
     view_minutes_per_day, watch_glossed, sim_days, created_at_ms";

pub(super) fn row_to_simulation(row: &PgRow) -> ShowSimulationRow {
    ShowSimulationRow {
        id: row.get("id"),
        lang: row.get("lang"),
        tmdb_id: row.get("tmdb_id"),
        media_type: row.get("media_type"),
        season_number: row.get("season_number"),
        title: row.get("title"),
        poster_url: row.get("poster_url"),
        rating: row.get("rating"),
        episode_count: row.get("episode_count"),
        total_runtime_minutes: row.get("total_runtime_minutes"),
        known_ratio: row.get("known_ratio"),
        gain_per_hour: row.get("gain_per_hour"),
        gained_count: row.get("gained_count"),
        seeded_count: row.get("seeded_count"),
        words_per_minute: row.get("words_per_minute"),
        speaking_ms: row.get("speaking_ms"),
        token_count: row.get("token_count"),
        reviews_per_day: row.get("reviews_per_day"),
        view_minutes_per_day: row.get("view_minutes_per_day"),
        watch_glossed: row.get("watch_glossed"),
        sim_days: row.get("sim_days"),
        created_at_ms: row.get("created_at_ms"),
    }
}

pub(super) fn row_to_chat_session(row: &PgRow) -> ChatSessionRow {
    ChatSessionRow {
        id: row.get("id"),
        lang: row.get("lang"),
        title: row.get("title"),
        goal: row.get("goal"),
        target_lemmas: row.get("target_lemmas"),
        covered_lemmas: row.get("covered_lemmas"),
        turn_count: row.get("turn_count"),
        outcome: row.get("outcome"),
        object_key: row.get("object_key"),
        part_count: row.get("part_count"),
        started_at_ms: row.get("started_at_ms"),
        ended_at_ms: row.get("ended_at_ms"),
        updated_at_ms: row.get("updated_at_ms"),
        deleted_at_ms: row.get("deleted_at_ms"),
    }
}

pub(super) fn row_to_api_key(row: &PgRow) -> ApiKeyRow {
    ApiKeyRow {
        id: row.get("id"),
        provider: row.get("provider"),
        key_value: row.get("key_value"),
        label: row.get("label"),
        exhausted_until_ms: row.get("exhausted_until_ms"),
        created_at_ms: row.get("created_at_ms"),
        sealed: row.get("sealed"),
        model: row.get("model"),
    }
}

/// Decode a `settings` leaf row (`key, value, value_type, version,
/// updated_at_ms`).
pub(super) fn row_to_leaf(row: &PgRow) -> Leaf {
    Leaf {
        key: row.get("key"),
        value: row.get("value"),
        value_type: row.get("value_type"),
        version: row.get("version"),
        updated_at_ms: row.get("updated_at_ms"),
    }
}

pub(super) fn playback_position_row(row: &PgRow) -> PlaybackPositionRow {
    PlaybackPositionRow {
        position_ms: row.get("position_ms"),
        duration_ms: row.get("duration_ms"),
        updated_at_ms: row.get("updated_at_ms"),
    }
}

pub(super) fn drive_token_row(row: &PgRow) -> DriveTokenRow {
    DriveTokenRow {
        refresh_token_enc: row.get("refresh_token_enc"),
        google_email: row.get("google_email"),
        confirmed: row.get("confirmed"),
        scope: row.get("scope"),
        created_at_ms: row.get("created_at_ms"),
        updated_at_ms: row.get("updated_at_ms"),
    }
}
