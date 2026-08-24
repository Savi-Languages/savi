//! SV-45 read-only triage probe against the production event log.
//! SELECT only — no writes. Run:
//!   set -a && . crates/savi-cloud/.env && set +a
//!   cargo run --release -p savi-cloud --features postgres --example sv45_probe

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("needs --features postgres");
}

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use sqlx::Row;
    let url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(2).connect(&url).await?;

    println!("== ratings per (user, lang) ==");
    let rows = sqlx::query(
        "SELECT user_id, lang, count(*) n, min(occurred_at_ms) first_ms, max(occurred_at_ms) last_ms
         FROM review_events GROUP BY 1,2 ORDER BY n DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        let n: i64 = r.get("n");
        let f: i64 = r.get("first_ms");
        let l: i64 = r.get("last_ms");
        println!(
            "  {} {} : {n} ratings, spanning {:.0} days",
            &r.get::<String, _>("user_id")[..8],
            r.get::<String, _>("lang"),
            (l - f) as f64 / 86_400_000.0
        );
    }

    println!("\n== reviews per CARD (lemma, sense_key, direction) ==");
    let rows = sqlx::query(
        "WITH per_card AS (
           SELECT user_id, lang, lemma, sense_key, direction, count(*) c
           FROM review_events GROUP BY 1,2,3,4,5)
         SELECT user_id, lang,
                count(*) cards,
                count(*) FILTER (WHERE c = 1) once,
                count(*) FILTER (WHERE c >= 2) twice_plus,
                count(*) FILTER (WHERE c >= 3) three_plus,
                round(avg(c)::numeric, 2) avg_reviews
         FROM per_card GROUP BY 1,2 ORDER BY cards DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        let cards: i64 = r.get("cards");
        let once: i64 = r.get("once");
        let tp: i64 = r.get("twice_plus");
        let three: i64 = r.get("three_plus");
        println!(
            "  {} {} : {cards} cards | once {once} ({:.0}%) | 2+ {tp} ({:.0}%) | 3+ {three} ({:.0}%) | avg {}",
            &r.get::<String, _>("user_id")[..8],
            r.get::<String, _>("lang"),
            100.0 * once as f64 / cards as f64,
            100.0 * tp as f64 / cards as f64,
            100.0 * three as f64 / cards as f64,
            r.get::<sqlx::types::BigDecimal, _>("avg_reviews")
        );
    }

    println!("\n== THE TEST: did the FIRST grade decide whether the card came back? ==");
    println!("   (only cards first reviewed >=30 days before the user's last rating)");
    let rows = sqlx::query(
        "WITH ranked AS (
           SELECT user_id, lang, lemma, sense_key, direction, rating, occurred_at_ms,
                  row_number() OVER (PARTITION BY user_id, lang, lemma, sense_key, direction
                                     ORDER BY occurred_at_ms) rn,
                  count(*)   OVER (PARTITION BY user_id, lang, lemma, sense_key, direction) c
           FROM review_events),
         last_seen AS (SELECT user_id, lang, max(occurred_at_ms) m FROM review_events GROUP BY 1,2),
         firsts AS (
           SELECT r.user_id, r.lang, r.rating, r.c
           FROM ranked r JOIN last_seen l ON l.user_id = r.user_id AND l.lang = r.lang
           WHERE r.rn = 1 AND r.occurred_at_ms <= l.m - 30*86400000)
         SELECT user_id, lang,
                CASE WHEN rating = 1 THEN 'FAIL (Again)' ELSE 'PASS (Hard/Good/Easy)' END outcome,
                count(*) n,
                count(*) FILTER (WHERE c >= 2) came_back
         FROM firsts GROUP BY 1,2,3 ORDER BY user_id, lang, outcome",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        let n: i64 = r.get("n");
        let back: i64 = r.get("came_back");
        println!(
            "  {} {} {:<24} : {back}/{n} came back ({:.0}%)",
            &r.get::<String, _>("user_id")[..8],
            r.get::<String, _>("lang"),
            r.get::<String, _>("outcome"),
            100.0 * back as f64 / n.max(1) as f64
        );
    }

    println!("\n== gap (days) between review 1 and review 2, by first grade ==");
    let rows = sqlx::query(
        "WITH ranked AS (
           SELECT user_id, lang, lemma, sense_key, direction, rating, occurred_at_ms,
                  row_number() OVER (PARTITION BY user_id, lang, lemma, sense_key, direction
                                     ORDER BY occurred_at_ms) rn
           FROM review_events),
         pairs AS (
           SELECT a.user_id, a.lang, a.rating first_rating,
                  (b.occurred_at_ms - a.occurred_at_ms)/86400000.0 gap_days
           FROM ranked a JOIN ranked b
             ON a.user_id=b.user_id AND a.lang=b.lang AND a.lemma=b.lemma
            AND a.sense_key=b.sense_key AND a.direction=b.direction
           WHERE a.rn=1 AND b.rn=2)
         SELECT user_id, lang,
                CASE WHEN first_rating = 1 THEN 'FAIL' ELSE 'PASS' END outcome,
                count(*) n,
                round(percentile_cont(0.5) WITHIN GROUP (ORDER BY gap_days)::numeric,1) median_gap
         FROM pairs GROUP BY 1,2,3 ORDER BY user_id, lang, outcome",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "  {} {} {:<5} : n={} median gap {} d",
            &r.get::<String, _>("user_id")[..8],
            r.get::<String, _>("lang"),
            r.get::<String, _>("outcome"),
            r.get::<i64, _>("n"),
            r.get::<sqlx::types::BigDecimal, _>("median_gap")
        );
    }

    Ok(())
}
