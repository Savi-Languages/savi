use super::fixtures::{app, app_sharing, app_with_state, get, post, send, T0};
use super::*;

#[tokio::test]
async fn heard_text_tokenizes_in_the_cloud_and_feeds_the_report() {
    let app = app();
    // A Drive-sourced episode on web: the client sends the LINE TEXT; the cloud
    // tokenizes it with the JA analyzer and records exposures.
    let (status, body) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "ja",
                "text": "黙秘 黙秘",
                "source": "episode:Show/Ep1:line:3",
                "occurredAtMs": T0 + 1000
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(
        body["lemmas"].as_i64().unwrap() >= 1,
        "tokenized something: {body}"
    );

    // Hearing 黙秘 twice (across the same or repeated calls) moves it into the
    // word box, exactly as the daemon's heard path would.
    send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({ "lang": "ja", "text": "黙秘" }),
        ),
    )
    .await;
    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let box_lemmas: Vec<&str> = report["wordBox"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(box_lemmas.contains(&"黙秘"), "wordBox: {report}");
}

#[tokio::test]
async fn heard_text_credits_only_the_named_surfaces_in_context() {
    // Scene practice credits the learner's sentence in parts: words recalled
    // under one source, words copied off the screen under another. It used to
    // post each part as its own text, `昨日 、 学校 へ 行っ た 。`, which the
    // analyzer read as 行う. Now the sentence goes whole and the parts are a
    // filter, so the analyzer reads what was said.
    let app = app();
    let line = "昨日、学校へ行った。";
    let (status, spoken) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "ja",
                "text": line,
                "source": "chat:spoken:s1",
                "onlySurfaces": ["行っ"],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{spoken}");
    assert_eq!(spoken["lemmas"], 1, "only the recalled word: {spoken}");
    let (_, echoed) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "ja",
                "text": line,
                "source": "chat:echo:s1",
                "onlySurfaces": ["昨日", "学校"],
            }),
        ),
    )
    .await;
    assert_eq!(echoed["lemmas"], 2, "only the copied words: {echoed}");

    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let lemmas: Vec<&str> = ["new", "wordBox"]
        .iter()
        .flat_map(|k| report[k].as_array().unwrap().iter())
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(lemmas.contains(&"行く"), "{report}");
    assert!(!lemmas.contains(&"行う"), "{report}");

    // An empty filter records nothing, rather than everything.
    let (_, none) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "ja", "text": line, "onlySurfaces": [],
            }),
        ),
    )
    .await;
    assert_eq!(none["lemmas"], 0, "{none}");
}

#[tokio::test]
async fn heard_partial_retry_keeps_original_positions_and_fills_only_gaps() {
    let (app, state) = app_with_state();
    let path = "/v2/events/heard";
    // An old offline listen is still valid. First store only position 1.
    let mut body = serde_json::json!({
        "lang": "es", "text": "gato perro gato", "eventId": "q-123",
        "occurredAtMs": 1, "onlySurfaces": ["perro"]
    });
    let (status, partial) = send(&app, post(path, body.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(partial["lemmas"], 1);
    let rows = state.store.streams("leon", "es").await.unwrap().0;
    assert_eq!(rows.len(), 1);
    let original = &rows[0].id;
    // The same outbox can retry after a server update.
    assert_eq!(
        original,
        "savi.heard.v1:5a4d466f-4601-5fc0-919a-787d1967606b"
    );

    body.as_object_mut().unwrap().remove("onlySurfaces");
    for _ in 0..2 {
        let (status, data) = send(&app, post(path, body.clone())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(data["eventId"], "q-123");
        assert_eq!(data["lemmas"], 3);
        let rows = state.store.streams("leon", "es").await.unwrap().0;
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|e| e.occurred_at_ms == 1));
        assert!(rows
            .iter()
            .any(|e| &e.id == original && e.surface == "perro"));
        assert_eq!(rows.iter().filter(|e| e.surface == "gato").count(), 2);
    }
    // A fresh listen of the same words still counts.
    body["eventId"] = "q-124".into();
    assert_eq!(send(&app, post(path, body)).await.0, StatusCode::OK);
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 6);
}

async fn check_parallel_listens(
    a: axum::Router,
    b: axum::Router,
    state: Arc<AppState>,
) {
    let user = uuid::Uuid::new_v4().to_string();
    let other = uuid::Uuid::new_v4().to_string();
    let make = |owner: &str, path: &str| {
        let body = serde_json::json!({
            "lang": "ja", "text": "黙秘 黙秘",
            "eventId": "native:listen.42", "occurredAtMs": T0
        });
        let mut req = post(path, body);
        req.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer dev:{owner}").parse().unwrap(),
        );
        req
    };
    let standard = "/v2/events/heard";
    let strict = "/v2/events/heard-once";
    let (left, right) = tokio::join!(
        send(&a, make(&user, standard)),
        send(&b, make(&user, strict))
    );
    for (status, body) in [left, right, send(&b, make(&other, strict)).await] {
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["lemmas"], 2);
        assert_eq!(body["eventId"], "native:listen.42");
    }
    let mut ids = std::collections::HashSet::new();
    for owner in [user, other] {
        let rows = state.store.streams(&owner, "ja").await.unwrap().0;
        assert_eq!(rows.len(), 2);
        for e in rows {
            assert!(ids.insert(e.id));
        }
    }
}

#[tokio::test]
async fn heard_parallel_retries_are_idempotent_and_account_scoped() {
    let store = Arc::new(InMemoryStore::default());
    let (a, state) = app_sharing(store.clone());
    check_parallel_listens(a, app_sharing(store).0, state).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
#[ignore = "requires a disposable PostgreSQL DATABASE_URL"]
async fn heard_retries_across_independent_database_connections() {
    use savi_cloud::store::PgStore;
    let url = std::env::var("DATABASE_URL").unwrap();
    let a = PgStore::connect_for_tests(&url).await.unwrap();
    let b = PgStore::connect_for_tests(&url).await.unwrap();
    a.migrate().await.unwrap();
    let (a, state) = app_sharing(Arc::new(a));
    let (b, _) = app_sharing(Arc::new(b));
    check_parallel_listens(a.clone(), b.clone(), state.clone()).await;

    let user = uuid::Uuid::new_v4().to_string();
    let event_id = "native:partial-listen.42";
    let standard = "/v2/events/heard";
    let strict = "/v2/events/heard-once";
    let request = |path: &str, body: serde_json::Value| {
        let mut req = post(path, body);
        req.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer dev:{user}").parse().unwrap(),
        );
        req
    };

    let retry = serde_json::json!({
        "lang": "es", "text": "gato perro gato", "eventId": event_id,
        "occurredAtMs": T0, "source": "episode:retry"
    });
    let mut seed = retry.clone();
    seed["onlySurfaces"] = serde_json::json!(["perro"]);
    seed["source"] = "episode:seed".into();
    let (status, body) = send(&a, request(standard, seed)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!({"lemmas": 1, "eventId": event_id}));
    let initial = state.store.streams(&user, "es").await.unwrap().0;
    assert_eq!(initial.len(), 1);
    let seeded = &initial[0];
    assert_eq!(seeded.surface, "perro");
    assert_eq!(seeded.source.as_deref(), Some("episode:seed"));

    let (left, right) = tokio::join!(
        send(&a, request(standard, retry.clone())),
        send(&b, request(strict, retry))
    );
    for (status, body) in [left, right] {
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, serde_json::json!({"lemmas": 3, "eventId": event_id}));
    }

    let rows = state.store.streams(&user, "es").await.unwrap().0;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows.iter().find(|row| row.id == seeded.id), Some(seeded));
    let gaps: Vec<_> = rows.iter().filter(|row| row.id != seeded.id).collect();
    assert_eq!(gaps.len(), 2);
    assert_ne!(gaps[0].id, gaps[1].id);
    for gap in gaps {
        assert_eq!(gap.surface, "gato");
        assert_eq!(gap.source.as_deref(), Some("episode:retry"));
        assert_eq!(gap.occurred_at_ms, T0);
    }
}

#[tokio::test]
async fn heard_invalid_auth_cannot_store_encounters() {
    let (app, state) = app_with_state();
    let body = serde_json::json!({
        "lang": "es", "text": "gato", "eventId": "unauthorized-listen",
        "occurredAtMs": T0
    });

    for path in ["/v2/events/heard", "/v2/events/heard-once"] {
        let mut req = post(path, body.clone());
        req.headers_mut().insert(
            header::AUTHORIZATION,
            header::HeaderValue::from_static("Bearer leon"),
        );
        assert_eq!(send(&app, req).await.0, StatusCode::UNAUTHORIZED);
    }

    assert!(state
        .store
        .streams("leon", "es")
        .await
        .unwrap()
        .0
        .is_empty());
}

#[tokio::test]
async fn heard_strict_outbox_cannot_fall_back_to_a_new_listen() {
    let (app, state) = app_with_state();
    let (_, info) = send(&app, get("/v2/info")).await;
    assert_eq!(info["capabilities"]["heardOnceV1"], true);
    assert!(info["capabilities"].get("heardReceiptsV1").is_none());
    let body = serde_json::json!({"lang":"es", "text":"gato"});
    let (status, _) =
        send(&app, post("/v2/events/heard-once", body.clone())).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    for id in ["".into(), "bad/id".into(), "x".repeat(129)] {
        let mut invalid = body.clone();
        invalid["eventId"] = id.into();
        invalid["occurredAtMs"] = T0.into();
        let (status, _) = send(&app, post("/v2/events/heard", invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    for timestamp in [None, Some(i64::MAX)] {
        let invalid = serde_json::json!({
            "lang":"es", "text":"gato", "eventId":"q-123",
            "occurredAtMs":timestamp
        });
        let req = post("/v2/events/heard-once", invalid);
        assert_eq!(send(&app, req).await.0, StatusCode::BAD_REQUEST);
    }
    assert!(state
        .store
        .streams("leon", "es")
        .await
        .unwrap()
        .0
        .is_empty());
    for _ in 0..2 {
        let (_, reply) =
            send(&app, post("/v2/events/heard", body.clone())).await;
        assert_eq!(reply, serde_json::json!({"lemmas":1}));
    }
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 2);
}

#[tokio::test]
async fn heard_ingest_refreshes_reports_but_replays_do_not_rebuild() {
    let (app, state) = app_with_state();
    let uri =
        format!("/v2/words/es/distribution?gainsFrom={}", T0 - 86_400_000);
    let (status, before) = send(&app, get(&uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(before["summary"]["tracked"], 0);
    let (_, report_before) = send(&app, get("/v2/words/es/report")).await;
    let payload = serde_json::json!({
        "eventId":"cache-refresh",
        "lang":"es",
        "text":"nube",
        "occurredAtMs":savi_core::event::now_ms()
    });
    assert_eq!(
        send(&app, post("/v2/events/heard", payload.clone()))
            .await
            .0,
        StatusCode::OK
    );
    let (_, after) = send(&app, get(&uri)).await;
    assert_eq!(after["summary"]["tracked"], 1);
    let (_, report_after) = send(&app, get("/v2/words/es/report")).await;
    assert_ne!(report_before, report_after);
    assert_eq!(state.distribution_builds("leon", "es"), 2);
    assert_eq!(
        send(&app, post("/v2/events/heard", payload)).await.0,
        StatusCode::OK
    );
    assert_eq!(send(&app, get(&uri)).await.1, after);
    assert_eq!(send(&app, get("/v2/words/es/report")).await.1, report_after);
    assert_eq!(
        state.distribution_builds("leon", "es"),
        2,
        "retry does not invalidate unchanged data"
    );
}

#[tokio::test]
async fn heard_text_requires_auth_and_ignores_unanalyzed_languages() {
    let app = app();
    // No auth → 401.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/events/heard")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"lang":"ja","text":"黙秘"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // A language with no analyzer records nothing (0 lemmas), not an error.
    let (status, body) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({ "lang": "xx", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lemmas"], 0);
}

// ── SV-20: reviewer endpoints ───────────────────────────────────────────────
