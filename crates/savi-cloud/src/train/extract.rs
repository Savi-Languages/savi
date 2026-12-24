//! SV-23: pulling a reproducible snapshot of the event log out of Postgres.
//!
//! Read-only, and bounded by a fixed `seq`. Capture is live — ambient
//! encounters arrive while a run is in progress — so an unbounded query would
//! make two runs of the same command fit two different datasets and quietly
//! destroy reproducibility. The snapshot bound is written into the report.

use anyhow::Result;
use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{Direction, ReviewEvent, Selection};
use sqlx::{PgPool, Row};

pub struct Snapshot {
    pub seq: i64,
    pub encounters: Vec<TokenEncounter>,
    pub reviews: Vec<ReviewEvent>,
}

/// The highest `seq` currently present across both streams — the snapshot
/// bound.
pub async fn latest_seq(pool: &PgPool) -> Result<i64> {
    let row = sqlx::query(
        "SELECT GREATEST(
           COALESCE((SELECT max(seq) FROM token_encounters), 0),
           COALESCE((SELECT max(seq) FROM review_events), 0)
         )::bigint AS seq",
    )
    .fetch_one(pool)
    .await?;
    Ok(row.get::<i64, _>("seq"))
}

/// Load one language's streams for one user (or every user when `user` is
/// `None`), bounded at `seq`.
pub async fn load(
    pool: &PgPool,
    lang: &str,
    user: Option<&str>,
    seq: i64,
) -> Result<Snapshot> {
    let enc_rows = sqlx::query(
        "SELECT id, lang, surface, reading, pos, source, encounter_context, \
         gloss,
                occurred_at_ms, created_at_ms
         FROM token_encounters
         WHERE lang = $1 AND seq <= $2 AND ($3::text IS NULL OR user_id = $3)
         ORDER BY occurred_at_ms",
    )
    .bind(lang)
    .bind(seq)
    .bind(user)
    .fetch_all(pool)
    .await?;

    let encounters = enc_rows
        .iter()
        .map(|r| {
            let mut e = TokenEncounter::new(
                &r.get::<String, _>("lang"),
                &r.get::<String, _>("surface"),
                r.get::<Option<String>, _>("reading"),
            );
            e.id = r.get("id");
            e.pos = r.get("pos");
            e.source = r.get("source");
            e.gloss = r.get("gloss");
            e.encounter_context = r
                .get::<Option<String>, _>("encounter_context")
                .and_then(|c| parse_context(&c))
                .unwrap_or(EncounterContext::Bare);
            e.occurred_at_ms = r.get("occurred_at_ms");
            e.created_at_ms = r.get("created_at_ms");
            e
        })
        .collect();

    let rev_rows = sqlx::query(
        "SELECT id, lang, lemma, sense_key, gloss, direction, rating, selection,
                occurred_at_ms, created_at_ms
         FROM review_events
         WHERE lang = $1 AND seq <= $2 AND ($3::text IS NULL OR user_id = $3)
         ORDER BY occurred_at_ms",
    )
    .bind(lang)
    .bind(seq)
    .bind(user)
    .fetch_all(pool)
    .await?;

    let reviews = rev_rows
        .iter()
        .map(|r| ReviewEvent {
            id: r.get("id"),
            lang: r.get("lang"),
            lemma: r.get("lemma"),
            sense_key: r.get("sense_key"),
            gloss: r.get("gloss"),
            direction: Direction::parse(&r.get::<String, _>("direction"))
                .unwrap_or(Direction::Comprehension),
            rating: r.get::<i16, _>("rating").clamp(1, 4) as u8,
            selection: r
                .get::<Option<String>, _>("selection")
                .as_deref()
                .and_then(Selection::parse),
            occurred_at_ms: r.get("occurred_at_ms"),
            created_at_ms: r.get("created_at_ms"),
        })
        .collect();

    Ok(Snapshot {
        seq,
        encounters,
        reviews,
    })
}

/// Which users have review history, so the CLI can report scope honestly
/// rather than implying a population fit.
pub async fn reviewers(
    pool: &PgPool,
    lang: &str,
) -> Result<Vec<(String, i64)>> {
    let rows = sqlx::query(
        "SELECT user_id, count(*)::bigint AS n FROM review_events
         WHERE lang = $1 GROUP BY 1 ORDER BY n DESC",
    )
    .bind(lang)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| (r.get("user_id"), r.get("n")))
        .collect())
}

fn parse_context(s: &str) -> Option<EncounterContext> {
    Some(match s {
        "bare" => EncounterContext::Bare,
        "glossed" => EncounterContext::Glossed,
        "hover_glossed" => EncounterContext::HoverGlossed,
        "review_comprehension" => EncounterContext::ReviewComprehension,
        "review_production" => EncounterContext::ReviewProduction,
        "review_audio" => EncounterContext::ReviewAudio,
        "line_incidental" => EncounterContext::LineIncidental,
        _ => return None,
    })
}
