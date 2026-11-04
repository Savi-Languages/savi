//! Throwaway diagnostic: who is holding Postgres backends? Run with the
//! TRANSACTION pooler URL (PGSTAT_URL) when the session pooler is starved —
//! this connects where slots still exist and inspects pg_stat_activity.
//!
//! ```sh
//! PGSTAT_URL="postgresql://...pooler.supabase.com:6543/postgres" \
//!   cargo run -p savi-cloud --features postgres --example pgstat
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use sqlx::Row;
    let url = std::env::var("PGSTAT_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await?;
    let rows = sqlx::query(
        "SELECT usename, application_name, state, count(*) AS n
         FROM pg_stat_activity GROUP BY 1,2,3 ORDER BY n DESC",
    )
    .fetch_all(&pool)
    .await?;
    for r in &rows {
        println!(
            "{:>3}  user={:<20} app={:<28} state={:?}",
            r.get::<i64, _>("n"),
            r.get::<Option<String>, _>("usename").unwrap_or_default(),
            r.get::<Option<String>, _>("application_name")
                .unwrap_or_default(),
            r.get::<Option<String>, _>("state"),
        );
    }
    for q in [
        "SELECT lang, count(*)::bigint AS n FROM token_encounters \
         GROUP BY lang",
        "SELECT count(DISTINCT user_id)::bigint AS n FROM token_encounters",
        "SELECT count(*)::bigint AS n FROM learning_actions",
    ] {
        match sqlx::query(q).fetch_all(&pool).await {
            Ok(rows) => {
                for r in &rows {
                    let lang: Option<String> = r.try_get("lang").ok();
                    println!("{q} -> lang={lang:?} n={}", r.get::<i64, _>("n"));
                }
                if rows.is_empty() {
                    println!("{q} -> (no rows)");
                }
            }
            Err(e) => println!("{q} -> err {e}"),
        }
    }
    let total: i64 = sqlx::query("SELECT count(*) AS n FROM pg_stat_activity")
        .fetch_one(&pool)
        .await?
        .get("n");
    let max: String = sqlx::query("SHOW max_connections")
        .fetch_one(&pool)
        .await?
        .get(0);
    println!("total backends: {total} / max_connections {max}");
    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
