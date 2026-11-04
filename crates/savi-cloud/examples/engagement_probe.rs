//! Throwaway diagnostic: reconstruct what happened around one engagement
//! session. Prints every engagement row, review event, and review-context
//! encounter in a window around PROBE_START_MS, so an under-recorded session
//! can be compared against the review activity that actually happened.
//!
//! ```sh
//! PROBE_START_MS=1785659200311 \
//!   cargo run -p savi-cloud --features postgres --example engagement_probe
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use sqlx::Row;
    let url = std::env::var("DATABASE_URL")?;
    let start: i64 = std::env::var("PROBE_START_MS")
        .unwrap_or_else(|_| "1785659200311".into())
        .parse()?;
    let from = start - 30 * 60_000;
    let to = start + 3 * 60 * 60_000;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await?;

    println!("== engagement_sessions in [{from}, {to}] ==");
    let rows = sqlx::query(
        "SELECT id, user_id, kind, lang, source, engaged_ms, started_at_ms,
                ended_at_ms, tz_offset_min, created_at_ms
         FROM engagement_sessions
         WHERE started_at_ms BETWEEN $1 AND $2
         ORDER BY started_at_ms",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "{}  kind={:<9} lang={} engaged_ms={:>7} started={} ended={} \
                 created={} src={:?} user={}",
            r.get::<String, _>("id"),
            r.get::<String, _>("kind"),
            r.get::<String, _>("lang"),
            r.get::<i64, _>("engaged_ms"),
            r.get::<i64, _>("started_at_ms"),
            r.get::<i64, _>("ended_at_ms"),
            r.get::<i64, _>("created_at_ms"),
            r.get::<Option<String>, _>("source"),
            r.get::<String, _>("user_id"),
        );
    }
    if rows.is_empty() {
        println!("(no rows)");
    }

    println!("\n== review_events in window ==");
    let rows = sqlx::query(
        "SELECT lemma, direction, rating, occurred_at_ms, user_id
         FROM review_events
         WHERE occurred_at_ms BETWEEN $1 AND $2
         ORDER BY occurred_at_ms",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&pool)
    .await?;
    let mut prev: Option<i64> = None;
    for r in &rows {
        let at = r.get::<i64, _>("occurred_at_ms");
        let gap = prev.map(|p| at - p).unwrap_or(0);
        prev = Some(at);
        println!(
            "{}  +{:>6}ms  {:<20} {:<13} rating={} user={}",
            at,
            gap,
            r.get::<String, _>("lemma"),
            r.get::<String, _>("direction"),
            r.get::<i16, _>("rating"),
            r.get::<String, _>("user_id"),
        );
    }
    println!("review events: {}", rows.len());

    println!("\n== review-context token_encounters in window ==");
    let rows = sqlx::query(
        "SELECT count(*)::bigint AS n, min(occurred_at_ms) AS lo, \
         max(occurred_at_ms) AS hi
         FROM token_encounters
         WHERE occurred_at_ms BETWEEN $1 AND $2
           AND encounter_context IN ('review_comprehension', \
            'review_production')",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "n={} span=[{:?}, {:?}]",
            r.get::<i64, _>("n"),
            r.get::<Option<i64>, _>("lo"),
            r.get::<Option<i64>, _>("hi"),
        );
    }
    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
