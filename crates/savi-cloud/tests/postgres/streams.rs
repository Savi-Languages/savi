use super::fixtures::connect;
use super::*;

#[tokio::test]
async fn ingest_pull_streams_roundtrip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };

    // Unique per run so repeated runs (and a shared DB) don't interfere.
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    // A MULTI-ROW batch: same-SQL inserts in one transaction — the production
    // push shape, and the case that would self-collide if prepared statements
    // weren't handled.
    let encounters = vec![
        TokenEncounter::new("ja", "黙秘", None),
        TokenEncounter::new("ja", "容疑者", None),
        TokenEncounter::new("ja", "承認", None),
    ];
    let actions = vec![
        LearningAction::flagged("ja", "弊社", None),
        LearningAction::marked_known("ja", "取締役"),
    ];
    let batch = EventBatch {
        encounters,
        actions,
        ..Default::default()
    };

    let r1 = store.ingest(&user, batch.clone()).await.unwrap();
    assert_eq!(r1.stored, 5, "first ingest stores every row");
    let r2 = store.ingest(&user, batch).await.unwrap();
    assert_eq!(r2.stored, 0, "replay is idempotent on the client UUID");
    assert!(r2.max_seq >= r1.max_seq);

    // (streams grew a third element — review events — in SV-20; this gated
    // test only compiles when run with --features postgres, so the drift went
    // unnoticed until SV-30 ran it again.)
    let (encs, acts, revs) = store.streams(&user, "ja").await.unwrap();
    assert_eq!(encs.len(), 3);
    assert_eq!(acts.len(), 2);
    assert!(revs.is_empty(), "this batch carried no review events");
}

/// The warm read's watermark probe, against real Postgres (SV-26).
///
/// Two things here can only fail against the real thing:
///
/// 1. **`.persistent(false)`.** This is the one query in the codebase that
///    deliberately skips `deallocate_all` — the whole point is to cost ONE
///    round trip, and a slate-clearing trip first would double that. It gets
///    away with it by using the unnamed prepared statement, which cannot
///    collide across the pooler's multiplexed backends. If that reasoning is
///    wrong, it fails as `sqlx_s_N already exists` HERE and nowhere else.
/// 2. **The SQL itself.** `GREATEST` over three scalar subqueries returns NULL
///    if any is NULL in some engines' semantics; the in-memory store cannot
///    show that, and the failure mode is a probe that never matches, so every
///    warm read silently falls back to the slow path with nothing to say so.
#[tokio::test]
async fn the_event_watermark_probe_agrees_with_a_full_fetch_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping watermark probe Postgres test"
        );
        return;
    };
    let user = format!("it-watermark-{}", uuid::Uuid::new_v4());

    // Empty: no rows at all must read as `None`, not seq 0 — which is a real
    // row, and would make the probe agree with a watermark nobody set.
    assert_eq!(store.event_watermark(&user, "es").await.unwrap(), (None, 0));

    let batch = EventBatch {
        encounters: vec![
            TokenEncounter::new("es", "perro", None),
            TokenEncounter::new("es", "nube", None),
        ],
        actions: vec![LearningAction::marked_known("es", "saber")],
        ..Default::default()
    };
    store.ingest(&user, batch).await.unwrap();
    // Another language, to prove the probe is scoped: it must not see these.
    store
        .ingest(
            &user,
            EventBatch {
                encounters: vec![TokenEncounter::new("ja", "猫", None)],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // The probe must agree EXACTLY with what the fetch path would compute —
    // they are compared against each other in `projections()`, so a discrepancy
    // is not a slow path, it is a fold that never revalidates.
    let full = store.streams_since(&user, "es", i64::MIN).await.unwrap();
    let (max_seq, total_rows) =
        store.event_watermark(&user, "es").await.unwrap();
    assert_eq!(
        total_rows, 3,
        "three es rows, and the ja row is not one of them"
    );
    assert_eq!(
        total_rows, full.total_rows,
        "probe and fetch must count the same rows"
    );
    assert_eq!(
        max_seq,
        Some(full.max_seq),
        "probe and fetch must agree on the watermark"
    );

    // Called repeatedly on pooled connections — the prepared-statement case.
    for _ in 0..5 {
        assert_eq!(
            store.event_watermark(&user, "es").await.unwrap(),
            (max_seq, total_rows)
        );
    }

    store.purge_user_events_and_projection(&user).await.unwrap();
}
