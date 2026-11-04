//! How fast is the link to DATABASE_URL?
//!
//! Every cold Level-2 read transfers a user's whole encounter history, so this
//! link's throughput decides whether one completes at all — a laptop on a bad
//! path to the Supabase pooler has measured ~9 KB/s, turning a 4.5 MB history
//! into a seven-minute transfer that the client gives up on first.
//!
//! Run it whenever reads feel slow, or after changing networks:
//!   set -a && . crates/savi-cloud/.env && set +a cargo test -p savi-cloud
//!   --features postgres --test db_speed -- --nocapture
#![cfg(feature = "postgres")]

use savi_cloud::store::PgStore;

const SAMPLE_ROWS: i64 = 2000;
/// Rough bytes per encounter row on the wire, from the observed payloads.
const BYTES_PER_ROW: f64 = 120.0;

#[tokio::test]
async fn report_link_speed() {
    let Ok(url) = std::env::var("DATABASE_URL").map(|u| u.trim().to_string())
    else {
        eprintln!("DATABASE_URL unset — skipping link speed check");
        return;
    };
    if url.is_empty() {
        eprintln!("DATABASE_URL empty — skipping link speed check");
        return;
    }

    // Connection exhaustion is a FINDING, not a crash: the Supabase pooler
    // caps total clients across every process, so a running dev server plus a
    // test run can saturate it — and whichever request loses the race fails
    // with an unrelated-looking 500. Say that plainly rather than panicking.
    let measured = match PgStore::connect(&url).await {
        Ok(store) => store.measure_link(SAMPLE_ROWS).await,
        Err(e) => Err(anyhow::anyhow!(e)),
    };
    let (fixed, rows, elapsed) = match measured {
        Ok(v) => v,
        Err(e) if e.to_string().contains("EMAXCONNSESSION") => {
            println!(
                "\n  POOLER SATURATED — {e}\n  \
                 Every process sharing this DATABASE_URL draws from one small \
                  pool.\n  \
                 Stop the dev cloud (or other psql sessions) and re-run.\n"
            );
            return;
        }
        Err(e) => panic!("link measurement failed: {e}"),
    };

    if rows == 0 {
        println!("\n  no encounters in this database — nothing to measure\n");
        return;
    }
    let secs = elapsed.as_secs_f64().max(f64::EPSILON);
    let per_row_ms = elapsed.as_secs_f64() * 1000.0 / rows as f64;
    let kb_s = (rows as f64 * BYTES_PER_ROW) / secs / 1024.0;

    println!("\n  ── link to DATABASE_URL ──────────────────────────────");
    println!("  fixed cost per query : {fixed:?}");
    println!(
        "  fetched {rows} rows  : {elapsed:?}  ({per_row_ms:.1} ms/row, \
         ~{kb_s:.0} KB/s)"
    );
    // A 40k-row history is the shape that actually broke: extrapolate it.
    println!(
        "  → a 40k-row history would take ~{:.0}s to fetch",
        per_row_ms * 40_000.0 / 1000.0
    );
    println!(
        "  healthy is single-digit ms fixed cost and well under 1 ms/row."
    );
    println!("  ─────────────────────────────────────────────────────\n");
}
