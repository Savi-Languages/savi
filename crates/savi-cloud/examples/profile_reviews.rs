//! SV-23 dataset profile: is there enough review data to fit the depth weights?
//!
//! READ-ONLY. Answers the questions the training design hinges on — lapse rate
//! (events-per-parameter), how many ratings are a card's FIRST (where the
//! pre-review state is purely implicit and therefore purely a function of the
//! depth weights), and per-context coverage (whether each weight is
//! identifiable at all).
//!
//! ```sh
//! cargo run -p savi-cloud --features postgres --example profile_reviews
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use sqlx::Row;

    let url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await?;

    let section = |t: &str| println!("\n=== {t} ===");

    section("totals");
    for (label, q) in [
        (
            "review_events",
            "SELECT count(*)::bigint AS n FROM review_events",
        ),
        (
            "distinct users",
            "SELECT count(DISTINCT user_id)::bigint AS n FROM \
             review_events",
        ),
        (
            "distinct lemmas",
            "SELECT count(DISTINCT (user_id, lang, \
             lemma))::bigint AS n FROM review_events",
        ),
        (
            "distinct cards (lemma,sense,dir)",
            "SELECT count(DISTINCT (user_id, \
             lang, lemma, sense_key, direction))::bigint AS n FROM \
             review_events",
        ),
        (
            "token_encounters",
            "SELECT count(*)::bigint AS n FROM \
             token_encounters",
        ),
    ] {
        let n: i64 = sqlx::query(q).fetch_one(&pool).await?.get("n");
        println!("{label:<34} {n}");
    }

    section("rating distribution (1=Again 2=Hard 3=Good 4=Easy)");
    let rows = sqlx::query(
        "SELECT rating, count(*)::bigint AS n FROM review_events GROUP BY \
             rating ORDER BY rating",
    )
    .fetch_all(&pool)
    .await?;
    let total: i64 = rows.iter().map(|r| r.get::<i64, _>("n")).sum();
    for r in &rows {
        let n: i64 = r.get("n");
        println!(
            "rating {}  {:>6}  {:>5.1}%",
            r.get::<i16, _>("rating"),
            n,
            100.0 * n as f64 / total as f64
        );
    }

    section("by user x lang x direction");
    let rows = sqlx::query(
        "SELECT user_id, lang, direction, count(*)::bigint AS n,
                count(*) FILTER (WHERE rating = 1)::bigint AS lapses
         FROM review_events GROUP BY 1,2,3 ORDER BY n DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        let uid: String = r.get("user_id");
        let n: i64 = r.get("n");
        let lapses: i64 = r.get("lapses");
        println!(
            "user={:<10} lang={:<4} dir={:<14} n={:<6} lapses={:<5} ({:.1}%)",
            &uid[..uid.len().min(8)],
            r.get::<String, _>("lang"),
            r.get::<String, _>("direction"),
            n,
            lapses,
            100.0 * lapses as f64 / n as f64
        );
    }

    section("reviews per card — how many ratings are a card's FIRST?");
    let rows = sqlx::query(
        "WITH per_card AS (
           SELECT user_id, lang, lemma, sense_key, direction, count(*)::bigint \
            AS n
           FROM review_events GROUP BY 1,2,3,4,5
         )
         SELECT n AS reviews_on_card, count(*)::bigint AS cards, (n * \
          count(*))::bigint AS ratings
         FROM per_card GROUP BY n ORDER BY n",
    )
    .fetch_all(&pool)
    .await?;
    let mut cards_total = 0i64;
    for r in &rows {
        let k: i64 = r.get("reviews_on_card");
        let cards: i64 = r.get("cards");
        cards_total += cards;
        println!(
            "{k:>3} review(s) on card:  {cards:>5} cards  ({:>5} ratings)",
            r.get::<i64, _>("ratings")
        );
    }
    println!(
        "--> {cards_total} cards; {cards_total} of {total} ratings \
         ({:.0}%) are a card's first",
        100.0 * cards_total as f64 / total as f64
    );

    section("encounter_context mix, all encounters");
    let rows = sqlx::query(
        "SELECT lang, encounter_context, count(*)::bigint AS n
         FROM token_encounters WHERE occurred_at_ms > 1577836800000
         GROUP BY 1,2 ORDER BY lang, n DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "lang={:<4} {:<22} {:>9}",
            r.get::<String, _>("lang"),
            r.get::<String, _>("encounter_context"),
            r.get::<i64, _>("n"),
        );
    }

    section(
        "prior-encounter coverage per weight (LOWER BOUND — surface=lemma \
         only)",
    );
    // `token_encounters` stores SURFACE forms; surface→lemma is a read-time
    // Level-2 step (the analyzer), so a true join needs Rust. This exact-match
    // approximation undercounts inflected forms — treat as a floor. It answers
    // the question that matters: does any data touch each weight at all?
    let rows = sqlx::query(
        "WITH firsts AS (
           SELECT user_id, lang, lemma, min(occurred_at_ms) AS t0
           FROM review_events GROUP BY 1,2,3
         )
         SELECT e.encounter_context,
                count(*)::bigint AS encounters,
                count(DISTINCT (e.user_id, e.lang, lower(e.surface)))::bigint \
                 AS lemmas
         FROM token_encounters e
         JOIN firsts f
           ON f.user_id = e.user_id AND f.lang = e.lang AND f.lemma = \
            lower(e.surface)
         WHERE e.occurred_at_ms < f.t0 AND e.occurred_at_ms > 1577836800000
         GROUP BY 1 ORDER BY encounters DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "{:<22} {:>8} encounters across {:>5} reviewed lemmas",
            r.get::<String, _>("encounter_context"),
            r.get::<i64, _>("encounters"),
            r.get::<i64, _>("lemmas"),
        );
    }
    if rows.is_empty() {
        println!("(no prior encounters matched — surface/lemma mismatch)");
    }

    section("what IS a `bare` encounter? (source shape — reading vs hearing)");
    let rows = sqlx::query(
        "SELECT split_part(coalesce(source, '(none)'), ':', 1) AS kind,
                encounter_context, count(*)::bigint AS n
         FROM token_encounters
         WHERE lang = 'es' AND occurred_at_ms > 1577836800000
         GROUP BY 1,2 ORDER BY n DESC LIMIT 20",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "{:<16} {:<22} {:>8}",
            r.get::<String, _>("kind"),
            r.get::<String, _>("encounter_context"),
            r.get::<i64, _>("n"),
        );
    }

    section("SV-28 burst residue check (same lemma+source within 5 s)");
    let rows = sqlx::query(
        "WITH ordered AS (
           SELECT surface, source, occurred_at_ms,
                  lag(occurred_at_ms) OVER (
                    PARTITION BY user_id, lang, surface, source ORDER BY \
                     occurred_at_ms
                  ) AS prev
           FROM token_encounters WHERE occurred_at_ms > 1577836800000
         )
         SELECT count(*) FILTER (WHERE occurred_at_ms - prev < 5000)::bigint \
          AS within_5s,
                count(*)::bigint AS total
         FROM ordered WHERE prev IS NOT NULL",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        let w: i64 = r.get("within_5s");
        let t: i64 = r.get("total");
        println!(
            "{w} of {t} repeat-pairs are <5 s apart ({:.1}%)",
            100.0 * w as f64 / t.max(1) as f64
        );
    }

    section("review timeline (for a time-based holdout split)");
    let rows = sqlx::query(
        "SELECT to_char(to_timestamp(occurred_at_ms / 1000), 'YYYY-MM') AS \
         month,
                count(*)::bigint AS n
         FROM review_events GROUP BY 1 ORDER BY 1",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "{}  {:>6}",
            r.get::<String, _>("month"),
            r.get::<i64, _>("n")
        );
    }

    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
