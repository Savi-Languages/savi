use super::fixtures::{app, get, post, send, session, T0};
use super::*;

#[tokio::test]
async fn reader_counts_do_not_change_measured_time() {
    use serde_json::json;
    let app = app();
    let encounter = |id: &str, source: &str, lang: &str, at: i64| {
        json!({
            "id": id, "lang":lang, "surface":"雨", "source":source,
            "occurredAtMs":at, "createdAtMs":at
        })
    };
    let data = json!({"encounters":[
        encounter("early","reader:read","ja",T0-1),
        encounter("a","reader:read","ja",T0),
        encounter("b","reader:read","ja",T0+1),
        encounter("c","reader:read","ja",T0+900_000),
        encounter("audio","reader:listen","ja",T0),
        encounter("other","reader:read","es",T0),
        encounter("next","reader:read","ja",T0+1_800_000)
    ]});
    for stored in [7, 0] {
        let (status, body) = send(&app, post("/v2/events", data.clone())).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["stored"], stored);
    }
    let url =
        format!("/v2/stats/engagement?fromMs={T0}&toMs={}", T0 + 1_800_000);
    let (_, basic) = send(&app, get(&url)).await;
    assert!(basic.get("readingWordEncounters").is_none());
    let calendar = format!("{url}&includeReading=true");
    for lang in ["", "&lang=ja"] {
        let (status, report) =
            send(&app, get(&format!("{calendar}{lang}"))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            report["readingWordEncounters"],
            json!([
                {"bucketStartMs":T0,"count":2},
                {"bucketStartMs":T0+900_000,"count":1}
            ])
        );
        assert_eq!(report["totals"], basic["totals"]);
        assert_eq!(report["buckets"], json!([]));
        assert!(!report.to_string().contains("雨"));
    }
    let (_, empty) =
        send(&app, super::fixtures::get_as(&calendar, "other")).await;
    assert_eq!(empty["readingWordEncounters"], json!([]));
    let (_, other) = send(&app, get(&format!("{calendar}&lang=es"))).await;
    assert!(other.get("readingWordEncounters").is_none());
    let long = format!(
        "/v2/stats/engagement?fromMs={T0}&toMs={}&includeReading=true",
        T0 + 92 * 86_400_000
    );
    let (status, report) = send(&app, get(&long)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(report.get("readingWordEncounters").is_none());
}

#[tokio::test]
async fn ingest_then_read_engagement_buckets() {
    let app = app();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "sessions": [
                    session("s1", "watch", T0, 120_000),
                    session("s2", "watch", T0 + 60_000, 60_000),
                    session("s3", "listen", T0 + 120_000, 90_000),
                    // Next 15-minute bucket.
                    session("s4", "watch", T0 + 15 * 60_000, 30_000),
                ]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], 4);

    let (status, report) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 3_600_000
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(report["bucketMs"], 900_000);
    // Sparse and grouped by (bucket, kind): the two `watch` sessions in the
    // first bucket merge; `listen` stays its own row even though it is the
    // same episode, because kind is the depth axis.
    let buckets = report["buckets"].as_array().unwrap();
    assert_eq!(buckets.len(), 3);
    assert_eq!(buckets[0]["bucketStartMs"], T0);
    assert_eq!(buckets[0]["kind"], "watch");
    assert_eq!(buckets[0]["engagedMs"], 180_000);
    assert_eq!(buckets[1]["kind"], "listen");
    assert_eq!(buckets[1]["engagedMs"], 90_000);
    assert_eq!(buckets[2]["bucketStartMs"], T0 + 15 * 60_000);

    assert_eq!(report["totals"]["watchMs"], 210_000);
    assert_eq!(report["totals"]["listenMs"], 90_000);
    assert_eq!(report["totals"]["flashcardMs"], 0);

    // The same episode under two depths — one source, two entries.
    let top = report["topSources"].as_array().unwrap();
    assert_eq!(top.len(), 2);
    assert_eq!(top[0]["source"], "watch:netflix:80209013");
    assert_eq!(top[0]["kind"], "watch");
}

#[tokio::test]
async fn engagement_report_carries_speech_totals_by_kind() {
    // SV-30 measured WPM: sessions may carry speech-exposure stats; the report
    // sums them per kind so the client can average WPM under any kind filter.
    // Rows without stats (all history) contribute engaged time but no speech —
    // absence must never read as zero WPM.
    let app = app();

    let mut watched = session("s1", "watch", T0, 120_000);
    watched["speakingMs"] = serde_json::json!(80_000);
    watched["spokenTokenCount"] = serde_json::json!(200);
    watched["glossMode"] = serde_json::json!("glossed");
    let mut watched2 = session("s2", "watch", T0 + 120_000, 60_000);
    watched2["speakingMs"] = serde_json::json!(40_000);
    watched2["spokenTokenCount"] = serde_json::json!(100);
    let mut ambient = session("s3", "ambient", T0 + 240_000, 60_000);
    ambient["source"] = serde_json::json!("ambient:com.spotify.client");
    ambient["speakingMs"] = serde_json::json!(30_000);
    ambient["spokenTokenCount"] = serde_json::json!(90);
    let legacy = session("s4", "watch", T0 + 360_000, 60_000);

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({ "sessions": [watched,
             watched2,
             ambient,
             legacy] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], 4);

    let (status, report) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 3_600_000
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(report["speech"]["watch"]["speakingMs"], 120_000);
    assert_eq!(report["speech"]["watch"]["spokenTokenCount"], 300);
    assert_eq!(report["speech"]["ambient"]["speakingMs"], 30_000);
    assert_eq!(report["speech"]["ambient"]["spokenTokenCount"], 90);
    assert_eq!(
        report["speech"]["relisten"]["speakingMs"], 0,
        "no data is a zero SUM"
    );
    // The legacy row still engaged 60s of watch but added no speech.
    assert_eq!(report["totals"]["watchMs"], 240_000);
}

#[tokio::test]
async fn engagement_never_returns_a_date_string() {
    // The load-bearing contract: this endpoint does no calendar arithmetic, so
    // the client can cut local days with a real IANA timezone. A "YYYY-MM-DD"
    // appearing here would mean the server had picked a timezone for the user.
    let app = app();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({ "sessions": [session("s1",
         "watch",
         T0,
         60_000)] }),
        ),
    )
    .await;

    let (_, report) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 3_600_000
        )),
    )
    .await;

    let raw = report.to_string();
    assert!(
        !regex_lite_date(&raw),
        "the stats response must carry only UTC instants, got: {raw}"
    );
}

/// Crude "does this look like a YYYY-MM-DD?" scan — no regex dependency needed.
fn regex_lite_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.windows(10).any(|w| {
        w[..4].iter().all(u8::is_ascii_digit)
            && w[4] == b'-'
            && w[5..7].iter().all(u8::is_ascii_digit)
            && w[7] == b'-'
            && w[8..10].iter().all(u8::is_ascii_digit)
    })
}

#[tokio::test]
async fn engagement_is_language_scoped_and_window_scoped() {
    let app = app();
    let mut ja = session("s-ja", "relisten", T0, 60_000);
    ja["lang"] = serde_json::json!("ja");
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({ "sessions": [session("s-es",
                 "watch",
                 T0,
                 60_000),
                 ja] }),
        ),
    )
    .await;

    let (_, all) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 60_000
        )),
    )
    .await;
    assert_eq!(all["buckets"].as_array().unwrap().len(), 2);

    let (_, es) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?lang=es&fromMs={}&toMs={}",
            T0 - 1,
            T0 + 60_000
        )),
    )
    .await;
    assert_eq!(es["buckets"].as_array().unwrap().len(), 1);
    assert_eq!(es["totals"]["watchMs"], 60_000);

    // A window that starts after the session excludes it.
    let (_, later) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 + 1,
            T0 + 60_000
        )),
    )
    .await;
    assert!(later["buckets"].as_array().unwrap().is_empty());
    assert_eq!(later["totals"]["watchMs"], 0);
}

#[tokio::test]
async fn engagement_rejects_an_inverted_or_oversized_window() {
    let app = app();

    let (status, _) = send(
        &app,
        get(&format!("/v2/stats/engagement?fromMs={}&toMs={}", T0, T0)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let three_years = 3 * 365 * 86_400_000i64;
    let (status, _) = send(
        &app,
        get(&format!("/v2/stats/engagement?fromMs=0&toMs={three_years}")),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "the one unbounded-work surface needs a ceiling"
    );
}

#[tokio::test]
async fn engagement_requires_auth_and_is_per_user() {
    let app = app();
    let unauthed = Request::builder()
        .uri(&format!("/v2/stats/engagement?fromMs=0&toMs={}", T0 + 1))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({ "sessions": [session("s1",
         "watch",
         T0,
         60_000)] }),
        ),
    )
    .await;

    let other = Request::builder()
        .uri(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 60_000
        ))
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .body(Body::empty())
        .unwrap();
    let (status, report) = send(&app, other).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        report["buckets"].as_array().unwrap().is_empty(),
        "another user sees nothing"
    );
}

#[tokio::test]
async fn replaying_a_session_batch_credits_it_once() {
    let app = app();
    let batch = serde_json::json!({ "sessions": [session("s1",
         "watch",
         T0,
         120_000)] });

    let (_, first) = send(&app, post("/v2/events", batch.clone())).await;
    assert_eq!(first["stored"], 1);
    let (_, again) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(
        again["stored"], 0,
        "a retried push must not double-credit minutes of learning"
    );

    let (_, report) = send(
        &app,
        get(&format!(
            "/v2/stats/engagement?fromMs={}&toMs={}",
            T0 - 1,
            T0 + 60_000
        )),
    )
    .await;
    assert_eq!(report["totals"]["watchMs"], 120_000);
}

// ── Show artwork (SV-22) ────────────────────────────────────────────────────

#[tokio::test]
async fn netflix_estimates_stay_out_of_buckets_and_history_is_account_scoped() {
    let app = app();
    let sessions = serde_json::json!([
      {"id":"import-test",
           "kind":"watch",
           "lang":"ja",
           "source":"import:netflix:70523:S1E2:2026-09-01:record-a",
           "engagedMs":300000,
           "startedAtMs":1788321600000i64,
           "endedAtMs":1788321900000i64,
           "createdAtMs":1788321600000i64},
      {"id":"watch-test",
           "kind":"watch",
           "lang":"ja",
           "source":"watch:netflix:123",
           "engagedMs":60000,
           "startedAtMs":1788321600000i64,
           "endedAtMs":1788321660000i64,
           "createdAtMs":1788321600000i64}
    ]);
    let (status, _) = send(
        &app,
        post("/v2/events", serde_json::json!({"sessions": sessions})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let uri = concat!(
        "/v2/stats/engagement",
        "?fromMs=1788300000000&toMs=1788400000000&lang=ja"
    );
    let (status, body) = send(&app, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["totals"]["watchMs"], 60000);
    assert_eq!(body["importedDays"][0]["date"], "2026-09-01");
    assert_eq!(body["importedDays"][0]["estimatedMs"], 300000);
    let (status, history) = send(
        &app,
        get("/v2/history/sessions?fromMs=1788300000000&toMs=1788400000000"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["sessions"].as_array().unwrap().len(), 2);
    let req = Request::builder()
        .uri("/v2/history/sessions?fromMs=1788300000000&toMs=1788400000000")
        .header(header::AUTHORIZATION, "Bearer dev:someone-else")
        .body(Body::empty())
        .unwrap();
    let (_, other) = send(&app, req).await;
    assert!(other["sessions"].as_array().unwrap().is_empty());
    let (status, _) = send(
        &app,
        get("/v2/history/sessions?fromMs=0&toMs=9999999999999"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn import_padding_does_not_change_partial_bucket_measured_totals() {
    let app = app();
    let (_, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({"sessions": [
              {"id":"inside-partial",
                   "kind":"watch",
                   "lang":"ja",
                   "engagedMs":100,
                   "startedAtMs":1200,
                   "endedAtMs":1300,
                   "createdAtMs":1200},
              {"id":"outside-partial",
                   "kind":"watch",
                   "lang":"ja",
                   "engagedMs":200,
                   "startedAtMs":1000,
                   "endedAtMs":1200,
                   "createdAtMs":1000}
            ]}),
        ),
    )
    .await;
    let (_, body) = send(
        &app,
        get("/v2/stats/engagement?fromMs=1100&toMs=2000&bucketMs=1000"),
    )
    .await;
    assert_eq!(body["totals"]["watchMs"], 100);
}
