use super::fixtures::connect;
use super::*;

/// The normalized `lemma_state` round trip, against real Postgres (SV-26).
///
/// Migration 0015 decomposes a fold across five tables on write and stitches it
/// back on read. Nothing else covers that SQL: the in-memory suite stores
/// `LemmaRow` directly, and the HTTP-level e2e suite additionally needs an
/// HS256 `SUPABASE_JWT_URL` that this deployment does not configure (it uses
/// JWKS/ES256), so it always skips. This needs only DATABASE_URL, because the
/// thing under test is the SQL, not the auth path.
#[tokio::test]
async fn lemma_state_round_trips_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping lemma_state Postgres test");
        return;
    };
    let user = format!("it-lemma-{}", uuid::Uuid::new_v4());
    let version = savi_cloud::lemma_state::PROJECTION_VERSION;

    // Absent until something is written.
    assert!(store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .is_none());

    // A projection exercising every child table: two directions of cards with
    // distinct senses, several forms, and both day sets.
    let mut cards = std::collections::HashMap::new();
    let mut comprehension = savi_core::review::LemmaCards::default();
    comprehension.senses.insert(
        "to know".into(),
        savi_core::review::PairState {
            stability: 12.5,
            difficulty: 6.25,
            anchor_ms: 1_753_189_200_000,
            reviews: 3,
        },
    );
    comprehension.exposure.insert("to know".into(), 7);
    comprehension
        .labels
        .insert("to know".into(), "to know".into());
    cards.insert(savi_core::review::Direction::Comprehension, comprehension);

    let mut production = savi_core::review::LemmaCards::default();
    production.senses.insert(
        "saber".into(),
        savi_core::review::PairState {
            stability: 1.0,
            difficulty: 5.0,
            anchor_ms: 1_753_189_300_000,
            reviews: 0,
        },
    );
    production.exposure.insert("saber".into(), 1);
    // No label for this sense — the column is nullable on purpose.
    cards.insert(savi_core::review::Direction::Production, production);

    // Two lines sharing ONE surface — precisely the write the pre-0017 primary
    // key (user_id, lang, lemma, surface) rejected. Only real Postgres can fail
    // this: the in-memory store has no such constraint, and in production the
    // symptom is a swallowed `lemma_state_save` error plus a full fold on every
    // subsequent read, which looks like slowness rather than breakage.
    let mut encountered_as = vec![
        savi_core::review::EncounterRef {
            surface: "sabía".into(),
            source: Some("episode:1:line:2".into()),
            at_ms: 1_753_189_200_000,
        },
        savi_core::review::EncounterRef {
            surface: "sabía".into(),
            source: Some("episode:1:line:88".into()),
            at_ms: 1_753_189_100_000,
        },
        savi_core::review::EncounterRef {
            surface: "sabes".into(),
            source: None, // nullable source
            at_ms: 1_753_100_000_000,
        },
    ];
    // Past `position` 9, so an ordering that sorted as text rather than as a
    // number ("10" before "2") could not pass by accident.
    for i in 0..9i64 {
        encountered_as.push(savi_core::review::EncounterRef {
            surface: format!("supiera{i}"),
            source: Some(format!("episode:2:line:{i}")),
            at_ms: 1_753_000_000_000 + i,
        });
    }

    let row = savi_cloud::lemma_state::LemmaRow {
        lemma: "saber".into(),
        cards,
        surface_upper: 2,
        surface_total: 9,
        encountered_as,
        review_days: vec![20_291, 20_293],
        agg: savi_core::vocab::LemmaAgg {
            knowledge_bucket: None,
            exposures: 9,
            exposure_days: [20_290i64, 20_291, 20_295].into_iter().collect(),
            first_seen_ms: Some(1_753_000_000_000),
            last_seen_ms: 1_753_189_200_000,
            latest_known_at: None, // stays absent, not 0
            latest_box_at: Some(1_753_189_100_000),
            bucket_since_ms: Some(1_753_189_100_000),
        },
        // Mature now, since a specific instant (migration 0016).
        maturity: Some((true, 1_753_150_000_000)),
        // Tapped in two scenes (migration 0033).
        scene_lapses: vec!["scene-a".into(), "scene-b".into()],
    };
    let saved = savi_cloud::store::PersistedProjection {
        rows: vec![row.clone()],
        folded_through_seq: 4242,
        folded_rows: 17,
        max_occurred_at_ms: 1_753_189_200_000,
    };
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();

    let loaded = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .expect("saved");
    assert_eq!(loaded.folded_through_seq, 4242);
    assert_eq!(loaded.folded_rows, 17);
    assert_eq!(loaded.max_occurred_at_ms, 1_753_189_200_000);
    assert_eq!(loaded.rows.len(), 1);

    let got = &loaded.rows[0];
    assert_eq!(got.lemma, "saber");
    assert_eq!((got.surface_upper, got.surface_total), (2, 9));
    // Ref ORDER is meaning, not decoration — it drives prompt rotation, and
    // `position` is the only thing that carries it (two refs can share both a
    // surface and an instant).
    assert_eq!(
        got.encountered_as, row.encountered_as,
        "every ref, in order, including the two lines sharing one surface"
    );
    assert_eq!(
        got.encountered_as[2].source, None,
        "a null source must stay None"
    );
    assert_eq!(got.review_days, vec![20_291, 20_293]);
    assert_eq!(
        got.scene_lapses, row.scene_lapses,
        "the one-lapse-per-scene cap must survive a restore"
    );
    assert_eq!(got.agg.exposures, 9);
    assert_eq!(got.agg.exposure_days, row.agg.exposure_days);
    assert_eq!(got.agg.first_seen_ms, Some(1_753_000_000_000));
    assert_eq!(
        got.agg.latest_known_at, None,
        "absent must not come back as 0"
    );
    assert_eq!(got.agg.latest_box_at, Some(1_753_189_100_000));
    // Migration 0016. These are the columns a cold instance cannot re-derive:
    // a bucket transition is knowable only during the fold that produced it,
    // so if they do not survive the round trip the Words tab reports zero
    // progress in every window with nothing in the response to say why.
    assert_eq!(got.agg.bucket_since_ms, Some(1_753_189_100_000));
    assert_eq!(got.maturity, Some((true, 1_753_150_000_000)));

    let comp = &got.cards[&savi_core::review::Direction::Comprehension];
    assert_eq!(comp.senses["to know"].stability, 12.5);
    assert_eq!(comp.senses["to know"].reviews, 3);
    assert_eq!(comp.exposure["to know"], 7);
    assert_eq!(comp.labels["to know"], "to know");
    let prod = &got.cards[&savi_core::review::Direction::Production];
    assert!(
        prod.labels.is_empty(),
        "a sense with no label must not invent one"
    );

    // A newer rule set must not serve rows folded under the old one.
    assert!(store
        .lemma_state_load(&user, "es", version + 1)
        .await
        .unwrap()
        .is_none());

    // A re-save REPLACES rather than accumulating.
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();
    let again = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        again.rows.len(),
        1,
        "a second save must replace, not duplicate"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
    assert!(store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .is_none());
}

/// All three maturity states through real Postgres (migration 0016).
///
/// The edge is stored as TWO nullable columns — `mature_since_ms` and
/// `de_matured_at_ms` — which are mutually exclusive, plus the both-NULL case
/// for a word that has never matured. Three states, three column patterns, and
/// only real SQL can show that NULL comes back as `None` rather than 0: an
/// entry instant of 0 reads as "entered at the epoch", which silently means
/// "never a gain" for every window forever.
#[tokio::test]
async fn every_maturity_state_round_trips_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping maturity-state Postgres test");
        return;
    };
    let user = format!("it-maturity-{}", uuid::Uuid::new_v4());
    let version = savi_cloud::lemma_state::PROJECTION_VERSION;

    let row = |lemma: &str, maturity, bucket_since| {
        savi_cloud::lemma_state::LemmaRow {
            lemma: lemma.into(),
            cards: Default::default(),
            surface_upper: 0,
            surface_total: 1,
            encountered_as: Vec::new(),
            review_days: Vec::new(),
            agg: savi_core::vocab::LemmaAgg {
                knowledge_bucket: None,
                exposures: 1,
                exposure_days: Default::default(),
                first_seen_ms: Some(1_753_000_000_000),
                last_seen_ms: 1_753_000_000_000,
                latest_known_at: None,
                latest_box_at: None,
                bucket_since_ms: bucket_since,
            },
            maturity,
            scene_lapses: Vec::new(),
        }
    };
    let saved = savi_cloud::store::PersistedProjection {
        rows: vec![
            row(
                "mature",
                Some((true, 1_753_100_000_000)),
                Some(1_753_000_000_000),
            ),
            row(
                "lapsed",
                Some((false, 1_753_200_000_000)),
                Some(1_753_000_000_000),
            ),
            row("never", None, None),
        ],
        folded_through_seq: 1,
        folded_rows: 3,
        max_occurred_at_ms: 1_753_200_000_000,
    };
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();

    let loaded = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .expect("saved");
    let by_lemma: std::collections::HashMap<_, _> =
        loaded.rows.iter().map(|r| (r.lemma.as_str(), r)).collect();

    assert_eq!(by_lemma["mature"].maturity, Some((true, 1_753_100_000_000)));
    assert_eq!(
        by_lemma["lapsed"].maturity,
        Some((false, 1_753_200_000_000))
    );
    assert_eq!(
        by_lemma["never"].maturity, None,
        "never mature is not the same as mature at 0"
    );
    assert_eq!(
        by_lemma["never"].agg.bucket_since_ms, None,
        "an absent entry instant must not decode as the epoch"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}
