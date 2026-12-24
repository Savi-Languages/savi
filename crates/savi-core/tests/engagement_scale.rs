//! How the engagement stats fold scales with session count.
//!
//! SV-26 warns that a slow read has two independent components — transferring
//! rows and folding them — and that `dev:local --db` conflates them by running
//! the cloud on a laptop against remote Supabase. This measures ONLY the fold,
//! deterministically, so a rollup table gets sized against the real cost
//! instead of a guess.
//!
//! Run with output:
//!   cargo test -p savi-core --test engagement_scale -- --nocapture

use savi_core::engagement::{
    bucket_over, speech_over, top_sources_over, totals_over, ActivityKind,
    EngagementSession, DEFAULT_BUCKET_MS,
};

const T0: i64 = 1_753_189_200_000;
const HOUR_MS: i64 = 3_600_000;

/// A plausible history: sessions spread over `days`, cycling the five kinds
/// and a handful of provenances (the real shape — a few apps and episodes, not
/// one source per session).
fn sessions(count: usize, days: i64) -> Vec<EngagementSession> {
    let kinds = [
        ActivityKind::Watch,
        ActivityKind::Relisten,
        ActivityKind::Listen,
        ActivityKind::Ambient,
        ActivityKind::Flashcard,
    ];
    let sources = [
        "watch:ep1",
        "relisten:ep2",
        "ambient:com.spotify",
        "flashcard:s1",
        "ambient:com.apple.Music",
    ];
    let span_ms = days * 24 * HOUR_MS;
    (0..count)
        .map(|i| {
            let kind = kinds[i % kinds.len()];
            let mut s = EngagementSession::new(
                kind,
                "es",
                60_000 + (i as i64 % 7) * 30_000,
                Some(sources[i % sources.len()].to_string()),
            );
            // Spread evenly across the window so buckets are realistically
            // sparse.
            s.started_at_ms = T0 + (i as i64 * span_ms) / count.max(1) as i64;
            s.ended_at_ms = s.started_at_ms + s.engaged_ms;
            s.tz_offset_min = -180; // Buenos Aires
            if matches!(kind, ActivityKind::Watch | ActivityKind::Relisten) {
                s.speaking_ms = Some(s.engaged_ms / 2);
                s.spoken_token_count = Some(s.engaged_ms / 400);
            }
            s
        })
        .collect()
}

/// The four folds `GET /v2/stats/engagement` runs per request.
fn full_read(rows: &[EngagementSession], bucket_ms: i64) -> usize {
    let buckets = bucket_over(rows, bucket_ms);
    let _ = totals_over(rows);
    let _ = top_sources_over(rows);
    let _ = speech_over(rows);
    buckets.len()
}

#[test]
fn engagement_fold_cost_by_session_count() {
    println!("\n  sessions   window   buckets(15m)   fold        per-row");
    println!("  ---------------------------------------------------------");
    for (count, days) in
        [(1_000, 30), (10_000, 90), (50_000, 365), (200_000, 730)]
    {
        let rows = sessions(count, days);

        let started = std::time::Instant::now();
        let bucket_count = full_read(&rows, DEFAULT_BUCKET_MS);
        let elapsed = started.elapsed();

        println!(
            "  {count:>8}   {days:>4}d   {bucket_count:>10}   {:>8.2?}   \
                 {:>7.2?}",
            elapsed,
            elapsed / count as u32
        );
    }
    println!();
}

/// What a coarser rollup grain would actually save. The API's 15-minute
/// default is what makes local-day division lossless for every real UTC offset
/// (+05:30, +05:45, +12:45), so moving to hourly is a portability trade — this
/// prices it.
#[test]
fn rollup_row_count_by_grain() {
    let rows = sessions(50_000, 365);
    println!("\n  50k sessions over 365d — rollup rows by grain");
    println!("  (grain, and rows if keyed (bucket, kind, source))");
    println!("  ---------------------------------------------------");
    for (label, bucket_ms) in [
        ("15 min", DEFAULT_BUCKET_MS),
        ("1 hour", HOUR_MS),
        ("1 day", 24 * HOUR_MS),
    ] {
        let buckets = bucket_over(&rows, bucket_ms);
        println!("  {label:>7}   {:>8} rows", buckets.len());
    }
    println!();
}
