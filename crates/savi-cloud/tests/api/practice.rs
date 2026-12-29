use super::fixtures::{app, app_sharing, get, post, send, session};
use super::*;

#[tokio::test]
async fn deliberate_apps_reclassify_ambient_time_as_practice() {
    // Founder request: time in Rosetta Stone should read as deliberate
    // practice, not background noise. The tap can't tell those apart, so the
    // user names the app and the projection re-reads history.
    let app = app();
    let t0 = 1_753_189_200_000i64;
    let session = |id: &str, source: &str| {
        serde_json::json!({
            "id": id, "kind": "ambient", "lang": "es", "source": source,
            "engagedMs": 300_000, "startedAtMs": t0, "endedAtMs": t0 + 300_000,
            "tzOffsetMin": 0, "createdAtMs": t0 + 300_000
        })
    };
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "sessions": [
                    session("s1", "ambient:com.rosettastone.Learn"),
                    session("s2", "ambient:com.spotify.client"),
                    // An iPad app on Apple silicon: the OS wraps the real
                    // reverse-DNS id in a `maccatalyst.` prefix. The stats
                    // UI hides that wrapper, so the user lists
                    // `com.rosettastone` — the match must see through it.
                    session(
                        "s3",
                        concat!(
                            "ambient:maccatalyst.com.",
                            "rosettastone.totale.companionhd"
                        )
                    ),
                ]
            }),
        ),
    )
    .await;

    let window = format!(
        "/v2/stats/engagement?fromMs={}&toMs={}",
        t0 - 1,
        t0 + 3_600_000
    );

    // Without the setting all three are ambient.
    let (_, before) = send(&app, get(&window)).await;
    assert_eq!(before["totals"]["ambientMs"], 900_000);
    assert_eq!(before["totals"]["flashcardMs"], 0);

    // Naming the app re-reads the SAME stored events.
    let (status, _) = send(
        &app,
        Request::builder()
            .method("PUT")
            .uri("/v2/settings/engagement.deliberateApps")
            .header(header::AUTHORIZATION, "Bearer dev:leon")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "value": "com.rosettastone",
                     "updatedAtMs": t0 })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(&app, get(&window)).await;
    assert_eq!(
        after["totals"]["flashcardMs"], 600_000,
        "both Rosetta apps read as practice — the Catalyst wrapper included"
    );
    assert_eq!(
        after["totals"]["ambientMs"], 300_000,
        "Spotify stays ambient"
    );

    // The bundle-id match is a case-insensitive prefix, so naming the vendor
    // covers its apps without listing each one.
    let sources: Vec<&str> = after["topSources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["source"].as_str().unwrap())
        .collect();
    assert!(
        sources.contains(&"ambient:com.rosettastone.Learn"),
        "provenance is untouched"
    );
}

#[tokio::test]
async fn deliberate_apps_get_their_thinking_gaps_credited() {
    // Drill apps go quiet while the learner thinks; the daemon closes a run
    // after a minute of silence, so the time BETWEEN runs vanished. Naming the
    // app bridges gaps up to ten minutes at read time — and only for it.
    let app = app();
    let t0 = 1_753_189_200_000i64;
    let session = |id: &str, source: &str, start: i64, end: i64| {
        serde_json::json!({
            "id": id, "kind": "ambient", "lang": "es", "source": source,
            "engagedMs": end - start, "startedAtMs": start, "endedAtMs": end,
            "tzOffsetMin": 0, "createdAtMs": end
        })
    };
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "sessions": [
                    // Two Rosetta runs with a 4-minute think between…
                    session("r1",
                         "ambient:com.rosettastone.Learn",
                         t0,
                         t0 + 120_000),
                    session("r2",
                         "ambient:com.rosettastone.Learn",
                         t0 + 360_000,
                         t0 + 480_000),
                    // …a third one a full HOUR later (a separate sitting)…
                    session("r3",
                         "ambient:com.rosettastone.Learn",
                         t0 + 4_080_000,
                         t0 + 4_200_000),
                    // …and Spotify with the same 4-minute gap, NOT bridged.
                    session("s1",
                         "ambient:com.spotify.client",
                         t0,
                         t0 + 120_000),
                    session("s2",
                         "ambient:com.spotify.client",
                         t0 + 360_000,
                         t0 + 480_000),
                ]
            }),
        ),
    )
    .await;
    let (status, _) = send(
        &app,
        Request::builder()
            .method("PUT")
            .uri("/v2/settings/engagement.deliberateApps")
            .header(header::AUTHORIZATION, "Bearer dev:leon")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "value": "com.rosettastone",
                     "updatedAtMs": t0 })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let window = format!(
        "/v2/stats/engagement?fromMs={}&toMs={}",
        t0 - 1,
        t0 + 7_200_000
    );
    let (_, report) = send(&app, get(&window)).await;
    // Rosetta: 3 × 2min of audio + the bridged 4-min think = 10 min practice.
    // The hour to the third run stays uncredited (a separate sitting).
    assert_eq!(
        report["totals"]["flashcardMs"], 600_000,
        "audio + bridged think"
    );
    // Spotify keeps only its audible 4 minutes — gaps in a playlist are
    // just the music being off.
    assert_eq!(report["totals"]["ambientMs"], 240_000);
}

/// SV-49: naming an app must not re-fetch every session in the window. The
/// bridging read used to call the raw `sessions` and filter in the handler —
/// ~100 stats reads/day × ~1,050 rows was ~24 MB/day of egress the response
/// never contained. The response body cannot show the fix (fetch-everything
/// answers identically), so the store counts the rows it serves.
#[tokio::test]
async fn gap_bridging_transfers_only_the_named_apps_rows() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    let t0 = 1_753_189_200_000i64;
    let session = |id: String, source: &str, start: i64, end: i64| {
        serde_json::json!({
            "id": id, "kind": "ambient", "lang": "es", "source": source,
            "engagedMs": end - start, "startedAtMs": start, "endedAtMs": end,
            "tzOffsetMin": 0, "createdAtMs": end
        })
    };
    // Two Rosetta runs around a bridgeable 4-minute think, drowned in forty
    // Spotify rows — the shape of a real day, where ambient noise dominates.
    let mut sessions = vec![
        session(
            "r1".into(),
            "ambient:com.rosettastone.Learn",
            t0,
            t0 + 120_000,
        ),
        session(
            "r2".into(),
            "ambient:com.rosettastone.Learn",
            t0 + 360_000,
            t0 + 480_000,
        ),
    ];
    for i in 0..40i64 {
        let start = t0 + i * 60_000;
        sessions.push(session(
            format!("noise{i}"),
            "ambient:com.spotify.client",
            start,
            start + 30_000,
        ));
    }
    send(
        &app,
        post("/v2/events", serde_json::json!({ "sessions": sessions })),
    )
    .await;
    let (status, _) = send(
        &app,
        Request::builder()
            .method("PUT")
            .uri("/v2/settings/engagement.deliberateApps")
            .header(header::AUTHORIZATION, "Bearer dev:leon")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "value": "com.rosettastone",
                     "updatedAtMs": t0 })
                .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let window = format!(
        "/v2/stats/engagement?fromMs={}&toMs={}",
        t0 - 1,
        t0 + 7_200_000
    );
    let (_, report) = send(&app, get(&window)).await;

    // The answer is unchanged from the fetch-everything implementation…
    assert_eq!(
        report["totals"]["flashcardMs"], 480_000,
        "audio + bridged think"
    );
    assert_eq!(
        report["totals"]["ambientMs"], 1_200_000,
        "the noise stays ambient"
    );

    // …but the transfer is not. Served rows: the rollup returns one group per
    // (bucket, kind, lang, source) — Spotify's forty rows span three 15-minute
    // buckets and Rosetta's two share one, so 4 — and the bridging read adds
    // ONLY Rosetta's 2 raw rows, where it used to add all 42.
    assert_eq!(
        store.session_rows_served(),
        6,
        "the stats read must not transfer sessions the bridge discards"
    );
}
