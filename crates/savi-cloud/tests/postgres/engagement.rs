use super::fixtures::connect;
use super::*;

#[tokio::test]
async fn calendar_buckets_only_the_owners_reader_words_on_postgres() {
    let Some(store) = connect().await else { return };
    let user = format!("itest-calendar-{}", uuid::Uuid::new_v4());
    let base = 1_753_189_200_000i64;
    let word = |lang: &str, source: &str, offset: i64| {
        let mut hit = TokenEncounter::new(lang, "雨", Some(source.into()));
        hit.occurred_at_ms = base + offset;
        hit
    };
    let words = vec![
        word("ja", "reader:read", -1),
        word("ja", "reader:read", 0),
        word("ja", "reader:read", 1),
        word("ja", "reader:read", 900_000),
        word("ja", "reader:read", 1_800_000),
        word("ja", "reader:listen", 0),
        word("es", "reader:read", 0),
    ];
    for expected in [7, 0] {
        let batch = EventBatch {
            encounters: words.clone(),
            ..Default::default()
        };
        assert_eq!(store.ingest(&user, batch).await.unwrap().stored, expected);
    }
    let end = base + 1_800_000;
    let counts = store.reader_counts(&user, base, end).await.unwrap();
    assert_eq!(counts, vec![(base, 2), (base + 900_000, 1)]);
    let other = format!("{user}-other");
    assert!(store
        .reader_counts(&other, base, end)
        .await
        .unwrap()
        .is_empty());
    store.purge_user_events_and_projection(&user).await.unwrap();
}

#[tokio::test]
async fn offline_mix_retries_credit_only_listened_milliseconds() {
    use savi_core::engagement::{ActivityKind, EngagementSession};

    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping offline mix Postgres test");
        return;
    };
    let user = format!("itest-mix-{}", uuid::Uuid::new_v4());
    let base = 1_753_189_200_000i64;
    // Mirror the mix player's synthetic seek, pause and skip. Neither the
    // eight-second pause nor the jumped-over dialogue belongs in the total.
    let mut blocks = Vec::new();
    for (offset, ms) in [(0, 600), (600, 300), (8900, 400)] {
        let mut block = EngagementSession::new(
            ActivityKind::Relisten,
            "ja",
            ms,
            Some("relisten:Offline mix".to_string()),
        );
        block.started_at_ms = base + offset;
        block.ended_at_ms = base + offset + ms;
        blocks.push(block);
    }
    for expected in [1, 0] {
        for block in &blocks {
            let batch = EventBatch {
                sessions: vec![block.clone()],
                ..Default::default()
            };
            assert_eq!(
                store.ingest(&user, batch).await.unwrap().stored,
                expected
            );
        }
    }
    let rows = store
        .sessions_rolled_up(&user, Some("ja"), base, base + 900_000, 900_000)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].engaged_ms, 1300);
    assert_eq!(rows[0].source.as_deref(), Some("relisten:Offline mix"));
    store.purge_user_events_and_projection(&user).await.unwrap();
}

#[tokio::test]
async fn session_speech_stats_roundtrip_on_real_postgres() {
    // 0011's columns: ingest a session WITH speech stats and one without;
    // both must come back exactly, NULLs staying NULL.
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    use savi_core::engagement::{ActivityKind, EngagementSession, GlossMode};

    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let base = 1_785_000_000_000i64;
    let mut with_stats =
        EngagementSession::new(ActivityKind::Watch, "es", 120_000, None);
    with_stats.started_at_ms = base;
    with_stats.ended_at_ms = base + 120_000;
    with_stats.speaking_ms = Some(80_000);
    with_stats.spoken_token_count = Some(200);
    with_stats.gloss_mode = Some(GlossMode::Glossed);
    let mut legacy =
        EngagementSession::new(ActivityKind::Relisten, "es", 60_000, None);
    legacy.started_at_ms = base + 200_000;
    legacy.ended_at_ms = base + 260_000;

    let batch = EventBatch {
        sessions: vec![with_stats.clone(), legacy],
        ..Default::default()
    };
    assert_eq!(store.ingest(&user, batch).await.unwrap().stored, 2);

    let rows = store
        .sessions(&user, Some("es"), base - 1, base + 1_000_000)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].speaking_ms, Some(80_000));
    assert_eq!(rows[0].spoken_token_count, Some(200));
    assert_eq!(rows[0].gloss_mode, Some(GlossMode::Glossed));
    assert_eq!(
        (rows[1].speaking_ms, rows[1].gloss_mode),
        (None, None),
        "NULL stays NULL"
    );
}

/// The engagement stats GROUP BY, against real Postgres (SV-26).
///
/// This existed only in `postgres_e2e.rs`, which additionally requires an HS256
/// `SUPABASE_JWT_URL` that this deployment does not configure — so it always
/// skipped, and a decode panic reached the founder instead: `SUM(bigint)`
/// yields NUMERIC in Postgres, and decoding NUMERIC as i64 blows up. A test
/// gated on more than it needs is a test that does not run.
#[tokio::test]
async fn engagement_rollup_decodes_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping engagement rollup Postgres test"
        );
        return;
    };
    let user = format!("it-eng-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000; // a 15-minute boundary
    const BUCKET_MS: i64 = 900_000;

    let session =
        |source: &str, at: i64, engaged: i64, speech: Option<(i64, i64)>| {
            let mut s = savi_core::engagement::EngagementSession::new(
                savi_core::engagement::ActivityKind::Watch,
                "es",
                engaged,
                Some(source.to_string()),
            );
            s.started_at_ms = at;
            s.ended_at_ms = at + engaged;
            if let Some((ms, tokens)) = speech {
                s.speaking_ms = Some(ms);
                s.spoken_token_count = Some(tokens);
            }
            s
        };

    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    // Same bucket AND source → must merge.
                    session("watch:ep1", T0, 60_000, Some((30_000, 90))),
                    session(
                        "watch:ep1",
                        T0 + 120_000,
                        30_000,
                        Some((20_000, 60)),
                    ),
                    // Same bucket, different source → must NOT merge.
                    session("watch:ep2", T0 + 180_000, 15_000, None),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // The decode itself is the regression: this panicked before the ::bigint
    // casts.
    let rolled = store
        .sessions_rolled_up(&user, Some("es"), T0, T0 + BUCKET_MS, BUCKET_MS)
        .await
        .unwrap();

    assert_eq!(
        rolled.len(),
        2,
        "two sources in one bucket stay separable: {rolled:?}"
    );
    let total: i64 = rolled.iter().map(|s| s.engaged_ms).sum();
    assert_eq!(
        total, 105_000,
        "SUM over the groups must equal the raw total"
    );

    let ep1 = rolled
        .iter()
        .find(|s| s.source.as_deref() == Some("watch:ep1"))
        .unwrap();
    assert_eq!(
        ep1.engaged_ms, 90_000,
        "the two same-source sessions merged"
    );
    assert_eq!(ep1.started_at_ms, T0, "floored to the bucket start");
    assert_eq!(
        ep1.speaking_ms,
        Some(50_000),
        "speech sums across the group"
    );
    assert_eq!(ep1.spoken_token_count, Some(150));

    let ep2 = rolled
        .iter()
        .find(|s| s.source.as_deref() == Some("watch:ep2"))
        .unwrap();
    assert_eq!(
        ep2.speaking_ms, None,
        "a group with no speech stays None, never 0"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// The prefix clause behind `sessions_rolled_up_by_source_prefix` against
/// real Postgres: only the matching groups come back (the stats read's
/// padded import window must not re-transfer the whole rollup), the match is
/// case-sensitive like the Rust reference, a source-less row never matches,
/// and `None` keeps `sessions_rolled_up` exactly as it was.
#[tokio::test]
async fn rollup_source_prefix_filters_in_sql_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping rollup-prefix Postgres test");
        return;
    };
    let user = format!("it-rollup-prefix-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000;
    const BUCKET_MS: i64 = 900_000;

    let session = |source: Option<&str>, at: i64, engaged: i64| {
        let mut s = savi_core::engagement::EngagementSession::new(
            savi_core::engagement::ActivityKind::Watch,
            "ja",
            engaged,
            source.map(str::to_string),
        );
        s.started_at_ms = at;
        s.ended_at_ms = at + engaged;
        s
    };

    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    // Two imports of the same day in one bucket → one group.
                    session(
                        Some("import:netflix:70523:S1E1:2026-09-01:a"),
                        T0,
                        300_000,
                    ),
                    session(
                        Some("import:netflix:70523:S1E2:2026-09-01:b"),
                        T0 + 60_000,
                        120_000,
                    ),
                    // Measured rows the prefix read must NOT transfer.
                    session(Some("watch:ep1"), T0 + 120_000, 60_000),
                    session(
                        Some("ambient:com.spotify.client"),
                        T0 + 180_000,
                        30_000,
                    ),
                    // Case matters, and a missing source never matches.
                    session(
                        Some("IMPORT:NETFLIX:70523:S1E3:2026-09-01:c"),
                        T0 + 240_000,
                        10_000,
                    ),
                    session(None, T0 + 300_000, 5_000),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let imports = store
        .sessions_rolled_up_by_source_prefix(
            &user,
            Some("ja"),
            T0,
            T0 + BUCKET_MS,
            BUCKET_MS,
            "import:netflix:",
        )
        .await
        .unwrap();
    assert_eq!(
        imports.len(),
        2,
        "one group per import source, nothing else: {imports:?}"
    );
    assert!(imports.iter().all(|s| s
        .source
        .as_deref()
        .unwrap()
        .starts_with("import:netflix:")));
    let total: i64 = imports.iter().map(|s| s.engaged_ms).sum();
    assert_eq!(
        total, 420_000,
        "SUM over the import groups equals the raw import total"
    );

    let all = store
        .sessions_rolled_up(&user, Some("ja"), T0, T0 + BUCKET_MS, BUCKET_MS)
        .await
        .unwrap();
    assert_eq!(
        all.len(),
        6,
        "the unfiltered rollup is untouched by the new clause: {all:?}"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// The SQL behind `deliberate_ambient_sessions` mirrors `is_deliberate_bundle`
/// clause for clause (SV-49) — prefix match, case-insensitive bundle, the
/// `maccatalyst.` unwrap — against real Postgres, so the two rules cannot
/// drift apart unnoticed.
#[tokio::test]
async fn deliberate_ambient_filter_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping deliberate-ambient Postgres test"
        );
        return;
    };
    let user = format!("it-delib-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000;

    let session = |id: &str,
                   kind: savi_core::engagement::ActivityKind,
                   source: &str,
                   at: i64| {
        let mut s = savi_core::engagement::EngagementSession::new(
            kind,
            "es",
            60_000,
            Some(source.to_string()),
        );
        s.id = format!("{user}-{id}");
        s.started_at_ms = at;
        s.ended_at_ms = at + 60_000;
        s
    };
    use savi_core::engagement::ActivityKind::{Ambient, Watch};
    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    session(
                        "hit",
                        Ambient,
                        "ambient:com.rosettastone.Learn",
                        T0,
                    ),
                    session(
                        "wrapped",
                        Ambient,
                        concat!(
                            "ambient:maccatalyst.com.",
                            "rosettastone.totale.companionhd"
                        ),
                        T0 + 60_000,
                    ),
                    session(
                        "cased",
                        Ambient,
                        "ambient:com.Rosettastone.Other",
                        T0 + 120_000,
                    ),
                    session(
                        "noise",
                        Ambient,
                        "ambient:com.spotify.client",
                        T0 + 180_000,
                    ),
                    session("watch", Watch, "watch:ep1", T0 + 240_000),
                    // In the log but outside the asked window.
                    session(
                        "late",
                        Ambient,
                        "ambient:com.rosettastone.Learn",
                        T0 + 7_200_000,
                    ),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let bundles = vec!["com.rosettastone".to_string()];
    let got = store
        .deliberate_ambient_sessions(
            &user,
            Some("es"),
            T0 - 1,
            T0 + 3_600_000,
            &bundles,
        )
        .await
        .unwrap();
    let mut ids: Vec<String> = got.iter().map(|s| s.id.clone()).collect();
    ids.sort_unstable();
    let expect: Vec<String> = ["cased", "hit", "wrapped"]
        .iter()
        .map(|id| format!("{user}-{id}"))
        .collect();
    assert_eq!(
        ids, expect,
        "exactly the named app's ambient rows, window-scoped"
    );

    assert!(
        store
            .deliberate_ambient_sessions(
                &user,
                Some("es"),
                T0 - 1,
                T0 + 3_600_000,
                &[]
            )
            .await
            .unwrap()
            .is_empty(),
        "no named apps, no rows"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

// ── SV-10's two tables, which no Postgres test touched before ──────────────
