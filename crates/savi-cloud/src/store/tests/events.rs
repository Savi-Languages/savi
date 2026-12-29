use super::*;

#[tokio::test]
async fn sessions_are_idempotent_isolated_and_window_scoped() {
    use savi_core::engagement::{ActivityKind, EngagementSession};

    let store = InMemoryStore::default();
    let base = 1_700_000_000_000i64;
    let mk = |id: &str, user_started: i64, lang: &str| EngagementSession {
        id: id.into(),
        kind: ActivityKind::Watch,
        lang: lang.into(),
        source: Some("watch:ep1".into()),
        engaged_ms: 60_000,
        started_at_ms: user_started,
        ended_at_ms: user_started + 60_000,
        tz_offset_min: -180,
        speaking_ms: None,
        spoken_token_count: None,
        gloss_mode: None,
        created_at_ms: user_started,
    };

    let batch = EventBatch {
        sessions: vec![mk("s1", base, "es"), mk("s2", base + 3_600_000, "ja")],
        ..Default::default()
    };
    let res = store.ingest("u1", batch.clone()).await.unwrap();
    assert_eq!(res.stored, 2);

    // Replay is a no-op — a session carries minutes of credit, so a
    // double-insert would inflate every downstream stat.
    assert_eq!(store.ingest("u1", batch).await.unwrap().stored, 0);

    let all = store
        .sessions("u1", None, base - 1, base + 10_000_000)
        .await
        .unwrap();
    assert_eq!(all.len(), 2);
    assert!(
        all[0].started_at_ms <= all[1].started_at_ms,
        "ordered by start"
    );

    // Language filter and the half-open window.
    let es = store
        .sessions("u1", Some("es"), base - 1, base + 10_000_000)
        .await
        .unwrap();
    assert_eq!(es.len(), 1);
    assert_eq!(es[0].id, "s1");

    let excl = store
        .sessions("u1", None, base, base + 3_600_000)
        .await
        .unwrap();
    assert_eq!(excl.len(), 1, "to_ms is exclusive, from_ms inclusive");
    assert_eq!(excl[0].id, "s1");

    // Another user sees none of it.
    assert!(store
        .sessions("u2", None, 0, i64::MAX)
        .await
        .unwrap()
        .is_empty());
}

/// SV-49: the store-side filter behind the gap-bridging read. One rule
/// with `is_deliberate_bundle` — prefix match, and the `maccatalyst.`
/// wrapper unwrapped — plus the `ambient:` source shape; rows the
/// bridging could never use stay in the store.
#[tokio::test]
async fn deliberate_ambient_sessions_filter_in_the_store() {
    use savi_core::engagement::{ActivityKind, EngagementSession};

    let store = InMemoryStore::default();
    let base = 1_700_000_000_000i64;
    let mk = |id: &str, kind: ActivityKind, source: Option<&str>| {
        EngagementSession {
            id: id.into(),
            kind,
            lang: "es".into(),
            source: source.map(String::from),
            engaged_ms: 60_000,
            started_at_ms: base,
            ended_at_ms: base + 60_000,
            tz_offset_min: 0,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: base,
        }
    };
    let batch = EventBatch {
        sessions: vec![
            mk(
                "hit",
                ActivityKind::Ambient,
                Some("ambient:com.rosettastone.Learn"),
            ),
            // The Catalyst wrapper must not hide a named app.
            mk(
                "wrapped",
                ActivityKind::Ambient,
                Some(concat!(
                    "ambient:maccatalyst.com.",
                    "rosettastone.totale.companionhd"
                )),
            ),
            // A prefix match is case-insensitive on the bundle.
            mk(
                "cased",
                ActivityKind::Ambient,
                Some("ambient:com.Rosettastone.Other"),
            ),
            mk(
                "other-app",
                ActivityKind::Ambient,
                Some("ambient:com.spotify.client"),
            ),
            // Not an `ambient:` source — bridging strips that prefix, so a
            // row without it can never be used.
            mk("not-ambient-src", ActivityKind::Watch, Some("watch:ep1")),
            mk("no-src", ActivityKind::Ambient, None),
        ],
        ..Default::default()
    };
    store.ingest("u1", batch).await.unwrap();

    let bundles = vec!["com.rosettastone".to_string()];
    let got = store
        .deliberate_ambient_sessions(
            "u1",
            Some("es"),
            base - 1,
            base + 3_600_000,
            &bundles,
        )
        .await
        .unwrap();
    let mut ids: Vec<&str> = got.iter().map(|s| s.id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(
        ids,
        ["cased", "hit", "wrapped"],
        "exactly the named app's ambient rows"
    );

    // The counter models the wire: only the rows RETURNED are charged.
    assert_eq!(
        store.session_rows_served(),
        3,
        "unreturned rows must not be charged"
    );

    // No named apps, no rows — the un-named path never pays at all.
    let none = store
        .deliberate_ambient_sessions(
            "u1",
            Some("es"),
            base - 1,
            base + 3_600_000,
            &[],
        )
        .await
        .unwrap();
    assert!(none.is_empty());
}

#[tokio::test]
async fn an_unusable_session_is_counted_stored_so_the_client_can_ack() {
    use savi_core::engagement::{ActivityKind, EngagementSession};

    let store = InMemoryStore::default();
    let junk = EngagementSession {
        id: "bad".into(),
        kind: ActivityKind::Watch,
        lang: "es".into(),
        source: None,
        engaged_ms: 0, // nothing to credit
        started_at_ms: 1_700_000_000_000,
        ended_at_ms: 1_700_000_000_000,
        tz_offset_min: 0,
        speaking_ms: None,
        spoken_token_count: None,
        gloss_mode: None,
        created_at_ms: 1_700_000_000_000,
    };
    let res = store
        .ingest(
            "u1",
            EventBatch {
                sessions: vec![junk],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // Counted, so the daemon acks and drops it from the outbox — refusing
    // it would wedge that client's queue forever.
    assert_eq!(res.stored, 1);
    assert!(store
        .sessions("u1", None, 0, i64::MAX)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn ingest_is_idempotent_and_assigns_monotonic_seq() {
    let store = InMemoryStore::default();
    let e = TokenEncounter::new("ja", "黙秘", None);
    let batch = EventBatch {
        encounters: vec![e.clone()],
        ..Default::default()
    };

    let r1 = store.ingest("u1", batch.clone()).await.unwrap();
    assert_eq!(r1.stored, 1);
    // Replay: dedup, nothing new stored, seq unchanged.
    let r2 = store.ingest("u1", batch).await.unwrap();
    assert_eq!(r2.stored, 0);
    assert_eq!(r1.max_seq, r2.max_seq);
}

#[tokio::test]
async fn streams_are_per_user() {
    let store = InMemoryStore::default();
    store
        .ingest(
            "u1",
            EventBatch {
                encounters: vec![TokenEncounter::new("ja", "黙秘", None)],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    store
        .ingest(
            "u2",
            EventBatch {
                encounters: vec![TokenEncounter::new("ja", "容疑者", None)],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let (encs, _acts, _revs) = store.streams("u1", "ja").await.unwrap();
    assert_eq!(encs.len(), 1, "u1 must not see u2's events");
    assert_eq!(encs[0].surface, "黙秘");
}

#[tokio::test]
async fn review_stream_ingests_dedups_and_serves_per_user() {
    use savi_core::review::{Direction, ReviewEvent};
    let store = InMemoryStore::default();
    let r = ReviewEvent::new(
        "es",
        "llevar",
        "to carry",
        Direction::Comprehension,
        3,
    );
    let batch = EventBatch {
        reviews: vec![r.clone()],
        ..Default::default()
    };

    let p1 = store.ingest("u1", batch.clone()).await.unwrap();
    assert_eq!(p1.stored, 1);
    let p2 = store.ingest("u1", batch).await.unwrap();
    assert_eq!(
        p2.stored, 0,
        "review ingest is idempotent on the client UUID"
    );

    let (_encs, _acts, revs) = store.streams("u1", "es").await.unwrap();
    assert_eq!(revs.len(), 1);
    assert_eq!(revs[0].sense_key, "carry");
    let (_e2, _a2, revs2) = store.streams("u2", "es").await.unwrap();
    assert!(revs2.is_empty(), "u2 must not see u1's reviews");
}

// ── Settings decomposition (SV-16) ───────────────────────────────────────
