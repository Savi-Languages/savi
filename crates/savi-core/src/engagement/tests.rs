use super::*;

fn session(
    kind: ActivityKind,
    started_at_ms: i64,
    engaged_ms: i64,
) -> EngagementSession {
    EngagementSession {
        id: uuid::Uuid::new_v4().to_string(),
        kind,
        lang: "es".into(),
        source: None,
        engaged_ms,
        started_at_ms,
        ended_at_ms: started_at_ms + engaged_ms,
        tz_offset_min: 0,
        speaking_ms: None,
        spoken_token_count: None,
        gloss_mode: None,
        created_at_ms: started_at_ms,
    }
}

#[test]
fn activity_kind_strings_round_trip() {
    for kind in ActivityKind::ALL {
        assert_eq!(ActivityKind::parse(kind.as_str()), Some(kind));
    }
    assert_eq!(ActivityKind::parse("watching"), None);
    assert_eq!(ActivityKind::parse("bare"), None);
}

#[test]
fn wire_spelling_is_camel_key_snake_value() {
    let mut s = session(ActivityKind::Listen, 1_700_000_000_000, 90_000);
    s.tz_offset_min = -180;
    s.source = Some("watch:netflix:80209013".into());
    let json = serde_json::to_string(&s).unwrap();

    assert!(json.contains(r#""kind":"listen""#), "json: {json}");
    assert!(json.contains(r#""engagedMs":90000"#), "json: {json}");
    assert!(json.contains(r#""startedAtMs":"#), "json: {json}");
    assert!(json.contains(r#""tzOffsetMin":-180"#), "json: {json}");

    let back: EngagementSession = serde_json::from_str(&json).unwrap();
    assert_eq!(back, s);
}

#[test]
fn tz_offset_defaults_to_utc_when_a_client_omits_it() {
    // Forward-compat with any client that predates the field: degrade to
    // UTC rather than rejecting the whole batch.
    let json = concat!(
        r#"{"#,
        "\n",
        r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
        r#""source": null,"#,
        "\n",
        r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
        r#""endedAtMs": 1010, "createdAtMs": 1010"#,
        "\n",
        r#"        }"#,
    );
    let parsed: EngagementSession = serde_json::from_str(json).unwrap();
    assert_eq!(parsed.tz_offset_min, 0);
    assert_eq!(parsed.kind, ActivityKind::Watch);
}

#[test]
fn sanitize_drops_non_positive_credit() {
    let now = 1_700_000_000_000;
    let mut zero = session(ActivityKind::Watch, now, 0);
    assert!(!zero.sanitize(now), "a zero-credit row carries nothing");

    let mut negative = session(ActivityKind::Watch, now, -5_000);
    assert!(!negative.sanitize(now));
}

#[test]
fn sanitize_clamps_credit_to_the_wall_span() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 1_000);
    // Claim 4 minutes of credit inside a 1-second window.
    s.engaged_ms = 240_000;
    s.ended_at_ms = s.started_at_ms + 1_000;
    assert!(s.sanitize(now));
    assert_eq!(s.engaged_ms, 1_000);
}

#[test]
fn sanitize_tolerates_small_jitter_against_the_span() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Relisten, now, 61_000);
    // 1s over — monotonic-vs-wall drift
    s.ended_at_ms = s.started_at_ms + 60_000;
    assert!(s.sanitize(now));
    assert_eq!(
        s.engaged_ms, 61_000,
        "benign jitter must not be clamped away"
    );
}

#[test]
fn sanitize_caps_at_max_session() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Listen, now, 60 * 60_000);
    assert!(s.sanitize(now));
    assert_eq!(s.engaged_ms, MAX_SESSION_MS);
}

#[test]
fn sanitize_pulls_back_a_wildly_future_clock() {
    let now = 1_700_000_000_000;
    // A device whose clock is a year ahead would park credit where no
    // window ever selects it.
    let mut s =
        session(ActivityKind::Watch, now + 365 * 24 * 60 * 60_000, 60_000);
    assert!(s.sanitize(now));
    assert_eq!(s.started_at_ms, now);
    assert_eq!(s.ended_at_ms, now + 60_000);
    assert_eq!(s.engaged_ms, 60_000);
}

#[test]
fn sanitize_keeps_monotonic_credit_when_the_wall_clock_stepped_backward() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 1_000);
    // An NTP correction (or the user editing the clock) lands `ended`
    // before `started`. The credit came from a monotonic clock and is
    // still good — that is the whole reason accrual doesn't use Date.now().
    s.ended_at_ms = s.started_at_ms - 10_000;

    assert!(
        s.sanitize(now),
        "real engaged time must survive a clock step"
    );
    assert_eq!(s.engaged_ms, 1_000, "monotonic duration is authoritative");
    assert_eq!(
        s.ended_at_ms,
        s.started_at_ms + 1_000,
        "the incoherent span is rebuilt from the credit"
    );
}

#[test]
fn an_inverted_span_still_cannot_mint_more_than_the_cap() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 60 * 60_000);
    s.ended_at_ms = s.started_at_ms - 1;

    assert!(s.sanitize(now));
    assert_eq!(
        s.engaged_ms, MAX_SESSION_MS,
        "the cap bounds the repair path too"
    );
    assert_eq!(s.ended_at_ms, s.started_at_ms + MAX_SESSION_MS);
}

#[test]
fn sanitize_drops_an_inverted_span_carrying_no_credit() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 0);
    s.ended_at_ms = s.started_at_ms - 10_000;
    assert!(!s.sanitize(now), "nothing to salvage without credit");
    assert_eq!(s.ended_at_ms, s.started_at_ms);
}

#[test]
fn sanitize_clamps_an_impossible_offset() {
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 1_000);
    s.tz_offset_min = 99_999;
    assert!(s.sanitize(now));
    assert_eq!(s.tz_offset_min, 14 * 60);
}

#[test]
fn buckets_align_to_the_bucket_grid() {
    let grid =
        1_700_000_000_000i64.div_euclid(DEFAULT_BUCKET_MS) * DEFAULT_BUCKET_MS;
    // Three sessions inside one 15-minute bucket, one in the next.
    let sessions = vec![
        session(ActivityKind::Watch, grid + 10, 60_000),
        session(ActivityKind::Watch, grid + 500_000, 30_000),
        session(ActivityKind::Listen, grid + 600_000, 20_000),
        session(ActivityKind::Watch, grid + DEFAULT_BUCKET_MS + 1, 15_000),
    ];
    let buckets = bucket_over(&sessions, DEFAULT_BUCKET_MS);

    assert_eq!(
        buckets,
        vec![
            EngagementBucket {
                bucket_start_ms: grid,
                kind: ActivityKind::Watch,
                engaged_ms: 90_000
            },
            EngagementBucket {
                bucket_start_ms: grid,
                kind: ActivityKind::Listen,
                engaged_ms: 20_000
            },
            EngagementBucket {
                bucket_start_ms: grid + DEFAULT_BUCKET_MS,
                kind: ActivityKind::Watch,
                engaged_ms: 15_000,
            },
        ]
    );
    assert!(buckets
        .iter()
        .all(|b| b.bucket_start_ms % DEFAULT_BUCKET_MS == 0));
}

#[test]
fn every_real_world_utc_offset_lands_on_a_bucket_boundary() {
    // The whole reason the bucket width is 15 minutes: the client must be
    // able to cut a local midnight exactly, for any zone that exists.
    for offset_min in [-720, -480, -210, -180, 0, 330, 345, 540, 765, 840] {
        let offset_ms = offset_min as i64 * 60_000;
        assert_eq!(
            offset_ms.rem_euclid(DEFAULT_BUCKET_MS),
            0,
            "offset {offset_min} min does not align to the bucket grid"
        );
    }
}

#[test]
fn buckets_skip_zero_credit_and_stay_sparse() {
    let grid = 0;
    let sessions = vec![
        session(ActivityKind::Watch, grid, 0),
        session(ActivityKind::Watch, grid + 10 * DEFAULT_BUCKET_MS, 1_000),
    ];
    let buckets = bucket_over(&sessions, DEFAULT_BUCKET_MS);
    assert_eq!(
        buckets.len(),
        1,
        "empty buckets are absent, not zero-filled"
    );
    assert_eq!(buckets[0].bucket_start_ms, 10 * DEFAULT_BUCKET_MS);
}

#[test]
fn buckets_floor_pre_epoch_instants() {
    // div_euclid, not `/`: truncation toward zero would fold the last
    // bucket of 1969 into the first of 1970.
    let buckets = bucket_over(
        &[session(ActivityKind::Watch, -1, 1_000)],
        DEFAULT_BUCKET_MS,
    );
    assert_eq!(buckets[0].bucket_start_ms, -DEFAULT_BUCKET_MS);
}

#[test]
fn totals_partition_by_kind() {
    let sessions = vec![
        session(ActivityKind::Watch, 0, 60_000),
        session(ActivityKind::Watch, 1_000, 30_000),
        session(ActivityKind::Flashcard, 2_000, 45_000),
        session(ActivityKind::Ambient, 3_000, 5_000),
    ];
    let totals = totals_over(&sessions);
    assert_eq!(totals.watch_ms, 90_000);
    assert_eq!(totals.flashcard_ms, 45_000);
    assert_eq!(totals.ambient_ms, 5_000);
    assert_eq!(totals.listen_ms, 0);
    assert_eq!(totals.total_ms(), 140_000);
}

#[test]
fn top_sources_rank_by_time_and_cap() {
    let mut sessions = Vec::new();
    for i in 0..(TOP_SOURCES + 5) {
        let mut s = session(
            ActivityKind::Watch,
            i as i64 * 1_000,
            (i as i64 + 1) * 1_000,
        );
        s.source = Some(format!("watch:ep{i:02}"));
        sessions.push(s);
    }
    // One sourceless session must not become a phantom entry.
    sessions.push(session(ActivityKind::Ambient, 0, 99_000));

    let top = top_sources_over(&sessions);
    assert_eq!(top.len(), TOP_SOURCES);
    assert_eq!(top[0].source, format!("watch:ep{:02}", TOP_SOURCES + 4));
    assert!(top.windows(2).all(|w| w[0].engaged_ms >= w[1].engaged_ms));
}

#[test]
fn top_sources_sum_the_same_source_across_sessions() {
    let mut a = session(ActivityKind::Relisten, 0, 60_000);
    a.source = Some("relisten:Show/S01E01".into());
    let mut b = session(ActivityKind::Relisten, 60_000, 30_000);
    b.source = Some("relisten:Show/S01E01".into());

    let top = top_sources_over(&[a, b]);
    assert_eq!(top.len(), 1);
    assert_eq!(top[0].engaged_ms, 90_000);
}

#[test]
fn a_source_watched_and_then_listened_to_splits_by_depth() {
    // The same episode at two depths must not be merged — the split is the
    // entire point of having `listen` distinct from `watch`.
    let mut watched = session(ActivityKind::Watch, 0, 60_000);
    watched.source = Some("watch:netflix:80209013".into());
    let mut heard = session(ActivityKind::Listen, 60_000, 40_000);
    heard.source = Some("watch:netflix:80209013".into());

    let top = top_sources_over(&[watched, heard]);
    assert_eq!(top.len(), 2);
    assert_eq!(top[0].kind, ActivityKind::Watch);
    assert_eq!(top[1].kind, ActivityKind::Listen);
}

#[test]
fn empty_input_reports_nothing() {
    assert!(bucket_over(&[], DEFAULT_BUCKET_MS).is_empty());
    assert_eq!(totals_over(&[]), EngagementByKind::default());
    assert!(top_sources_over(&[]).is_empty());
}

// ── Speech stats (measured WPM) ──────────────────────────────────────────

#[test]
fn speech_fields_default_to_none_when_a_client_omits_them() {
    // Every pre-speech-stats client and all history: the fields are simply
    // absent, and the row must parse — never fail the batch.
    let json = concat!(
        r#"{"#,
        "\n",
        r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
        r#""source": null,"#,
        "\n",
        r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
        r#""endedAtMs": 1010, "createdAtMs": 1010"#,
        "\n",
        r#"        }"#,
    );
    let parsed: EngagementSession = serde_json::from_str(json).unwrap();
    assert_eq!(parsed.speaking_ms, None);
    assert_eq!(parsed.spoken_token_count, None);
    assert_eq!(parsed.gloss_mode, None);
}

#[test]
fn speech_wire_spelling_round_trips() {
    let mut s = session(ActivityKind::Watch, 1_700_000_000_000, 90_000);
    s.speaking_ms = Some(60_000);
    s.spoken_token_count = Some(140);
    s.gloss_mode = Some(GlossMode::Glossed);
    let json = serde_json::to_string(&s).unwrap();

    assert!(json.contains(r#""speakingMs":60000"#), "json: {json}");
    assert!(json.contains(r#""spokenTokenCount":140"#), "json: {json}");
    assert!(json.contains(r#""glossMode":"glossed""#), "json: {json}");

    let back: EngagementSession = serde_json::from_str(&json).unwrap();
    assert_eq!(back, s);
}

#[test]
fn an_unrecognized_gloss_mode_survives_parsing_and_sanitizes_to_none() {
    // A future client shipping a third mode must not wedge today's batch
    // ingest; the row keeps its credit and only the mode degrades.
    let json = concat!(
        r#"{"#,
        "\n",
        r#"            "id": "s1", "kind": "watch", "lang": "es", "#,
        r#""source": null,"#,
        "\n",
        r#"            "engagedMs": 1000, "startedAtMs": 10, "#,
        r#""endedAtMs": 1010, "createdAtMs": 1010,"#,
        "\n",
        r#"            "glossMode": "subliminal""#,
        "\n",
        r#"        }"#,
    );
    let mut parsed: EngagementSession = serde_json::from_str(json).unwrap();
    assert_eq!(parsed.gloss_mode, Some(GlossMode::Unknown));
    assert!(parsed.sanitize(2_000));
    assert_eq!(parsed.gloss_mode, None, "unknown modes are never stored");
}

#[test]
fn sanitize_clamps_speech_exposure_to_engaged_credit() {
    // You cannot have heard more speech than the time you were engaged.
    let now = 1_700_000_000_000;
    let mut s = session(ActivityKind::Watch, now, 60_000);
    s.speaking_ms = Some(90_000);
    s.spoken_token_count = Some(200);
    assert!(s.sanitize(now + 60_000));
    assert_eq!(s.speaking_ms, Some(60_000));
    assert_eq!(s.spoken_token_count, Some(200));
}

#[test]
fn sanitize_drops_a_lone_or_non_positive_speech_half() {
    // A WPM datum needs both halves; half a datum is noise downstream.
    let now = 1_700_000_000_000;

    let mut tokens_only = session(ActivityKind::Watch, now, 60_000);
    tokens_only.spoken_token_count = Some(200);
    assert!(tokens_only.sanitize(now + 60_000));
    assert_eq!(tokens_only.spoken_token_count, None);

    let mut ms_only = session(ActivityKind::Watch, now, 60_000);
    ms_only.speaking_ms = Some(30_000);
    assert!(ms_only.sanitize(now + 60_000));
    assert_eq!(ms_only.speaking_ms, None);

    let mut zeroed = session(ActivityKind::Ambient, now, 60_000);
    zeroed.speaking_ms = Some(0);
    zeroed.spoken_token_count = Some(-5);
    assert!(zeroed.sanitize(now + 60_000));
    assert_eq!(
        (zeroed.speaking_ms, zeroed.spoken_token_count),
        (None, None)
    );
}

#[test]
fn gloss_mode_strings_round_trip() {
    for mode in [GlossMode::Bare, GlossMode::Glossed] {
        assert_eq!(GlossMode::parse(mode.as_str()), Some(mode));
    }
    assert_eq!(GlossMode::parse("subliminal"), None);
}

#[test]
fn speech_totals_sum_by_kind_and_skip_rows_without_stats() {
    let mut watched = session(ActivityKind::Watch, 0, 120_000);
    watched.speaking_ms = Some(80_000);
    watched.spoken_token_count = Some(200);
    let mut watched2 = session(ActivityKind::Watch, 200_000, 60_000);
    watched2.speaking_ms = Some(40_000);
    watched2.spoken_token_count = Some(100);
    let mut ambient = session(ActivityKind::Ambient, 400_000, 60_000);
    ambient.speaking_ms = Some(10_000);
    ambient.spoken_token_count = Some(30);
    // History without stats contributes engaged time but no speech datum.
    let legacy = session(ActivityKind::Watch, 600_000, 60_000);

    let speech = speech_over(&[watched, watched2, ambient, legacy]);
    assert_eq!(speech.watch.speaking_ms, 120_000);
    assert_eq!(speech.watch.spoken_token_count, 300);
    assert_eq!(speech.ambient.speaking_ms, 10_000);
    assert_eq!(speech.relisten, SpeechTotal::default());
    assert_eq!(speech.flashcard, SpeechTotal::default());
}
