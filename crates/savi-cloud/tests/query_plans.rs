//! What does the delta read actually cost, and WHERE?
//!
//! A diagnostic, not an assertion — same posture as `db_speed`. It answers the
//! one question logs cannot: of a slow read's wall-clock, how much is the
//! server executing the query and how much is the wire?
//!
//! `EXPLAIN (ANALYZE, BUFFERS)` reports server-side execution time. Subtract it
//! from the measured round trip and what is left is latency plus transfer. That
//! distinction decides the fix — a slow plan wants an index, a slow wire wants
//! fewer or smaller round trips — and guessing between them has cost this
//! project real time twice.
//!
//! Runs against the LARGEST user in the database, because a plan that is fine
//! on 5 rows is exactly the plan that goes quadratic on 40,000.
//!
//!   set -a && . crates/savi-cloud/.env && set +a cargo test -p savi-cloud
//!   --features postgres --test query_plans -- --nocapture
#![cfg(feature = "postgres")]

use savi_cloud::store::PgStore;

#[tokio::test]
async fn report_delta_read_query_plans() {
    let Ok(url) = std::env::var("DATABASE_URL").map(|u| u.trim().to_string())
    else {
        eprintln!("DATABASE_URL unset — skipping query plan report");
        return;
    };
    if url.is_empty() {
        eprintln!("DATABASE_URL empty — skipping query plan report");
        return;
    }
    let store = match PgStore::connect_for_tests(&url).await {
        Ok(s) => s,
        Err(e) => {
            println!("\n  could not connect: {e}\n");
            return;
        }
    };

    match store.explain_delta_read().await {
        Ok(report) => println!("\n{report}"),
        Err(e) => println!("\n  query plan probe failed: {e}\n"),
    }
}
