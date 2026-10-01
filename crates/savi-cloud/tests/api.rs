//! End-to-end HTTP tests over the in-memory store (no Postgres). Proves the
//! cloud's sync + Level-2 projection + JWT auth, with the real Japanese
//! analyzer doing lemmatization server-side.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app() -> axum::Router {
    app_with_state().0
}

/// The router plus its state, for tests that assert on the SV-26 projection
/// cache (which hangs off `AppState`, so it must be reachable to be observed).
fn app_with_state() -> (axum::Router, Arc<AppState>) {
    app_sharing(Arc::new(InMemoryStore::default()))
}

/// A router over a store someone else owns — for simulating a SECOND instance
/// (a Cloud Run cold start) against the same database: fresh memory, same rows.
fn app_sharing(store: Arc<InMemoryStore>) -> (axum::Router, Arc<AppState>) {
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    (build_router(state.clone()), state)
}

/// A router with a scripted AI transport, so the gloss path actually fills in
/// labels instead of returning decisions only.
fn app_with_ai(
    transport: Arc<dyn savi_cloud::ai::LlmTransport>,
) -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: Some(savi_cloud::ai::AiState::from_parts(
            vec![],
            vec!["k".into()],
            transport,
        )),
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

async fn send(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, json)
}

fn post(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get(uri: &str) -> Request<Body> {
    get_as(uri, "leon")
}

/// A read as somebody else — for asserting that a cache or projection is
/// scoped to its user.
fn get_as(uri: &str, user: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn read_endpoints_require_auth() {
    let res = app()
        .oneshot(
            Request::builder()
                .uri("/v2/words/ja/report")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn ingest_then_report_projects_in_the_cloud() {
    let app = app();
    // 黙秘 heard twice (→ word box); 容疑者 flagged (→ word box).
    let batch = serde_json::json!({
        "encounters": [
            {"id":"e1",
                "lang":"ja",
                "surface":"黙秘",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 1000,
                "createdAtMs": T0 + 1000},
            {"id":"e2",
                "lang":"ja",
                "surface":"黙秘",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 2000,
                "createdAtMs": T0 + 2000}
        ],
        "actions": [
            {"id":"a1",
                "kind":"flagged",
                "lang":"ja",
                "lemma":"容疑者",
                "pos":null,
                "source":null,
                "intervalDays":null,
                "occurredAtMs": T0 + 1500,
                "createdAtMs": T0 + 1500}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["stored"], 3);

    let (status, report) = send(&app, get("/v2/words/ja/report")).await;
    assert_eq!(status, StatusCode::OK, "body: {report}");
    let box_lemmas: Vec<&str> = report["wordBox"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["lemma"].as_str().unwrap())
        .collect();
    assert!(box_lemmas.contains(&"黙秘"), "wordBox: {report}");
    assert!(box_lemmas.contains(&"容疑者"), "wordBox: {report}");
}

#[tokio::test]
async fn mark_known_writes_to_the_cloud_and_excludes_from_report() {
    let app = app();
    // Hear 黙秘 once (would be "new"), then mark it known via the web write path.
    let batch = serde_json::json!({
        "encounters": [{"id":"e1",
            "lang":"ja",
            "surface":"黙秘",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": []
    });
    send(&app, post("/v2/events", batch)).await;

    let (status, ok) = send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"ja","lemma":"黙秘"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {ok}");

    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let new: Vec<&str> = report["new"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(
        !new.contains(&"黙秘"),
        "marked-known must be excluded from the report: {report}"
    );
}

#[tokio::test]
async fn buckets_include_known_which_the_report_excludes() {
    let app = app();
    // 黙秘 heard once then marked known (→ known); 容疑者 flagged (→ word_box).
    let batch = serde_json::json!({
        "encounters": [{"id":"e1",
            "lang":"ja",
            "surface":"黙秘",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": [{"id":"a1",
            "kind":"flagged",
            "lang":"ja",
            "lemma":"容疑者",
            "pos":null,
            "source":null,
            "intervalDays":null,
            "occurredAtMs": T0 + 1500,
            "createdAtMs": T0 + 1500}]
    });
    send(&app, post("/v2/events", batch)).await;
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"ja","lemma":"黙秘"}),
        ),
    )
    .await;

    // buckets is Known-inclusive: 黙秘 → known, 容疑者 → word_box.
    let (status, body) = send(&app, get("/v2/words/ja/buckets")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["buckets"]["黙秘"], "known",
        "known lemma appears in buckets: {body}"
    );
    assert_eq!(
        body["buckets"]["容疑者"], "word_box",
        "word_box lemma present: {body}"
    );

    // The same known lemma is absent from /report (New/WordBox only) — the gap
    // that made a Known-inclusive endpoint necessary for SV-13.
    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let report_lemmas: Vec<&str> = report["new"]
        .as_array()
        .unwrap()
        .iter()
        .chain(report["wordBox"].as_array().unwrap().iter())
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(
        !report_lemmas.contains(&"黙秘"),
        "known excluded from report: {report}"
    );
}

// (Pull endpoint removed — sync is push-only; clients read words from the
// cloud's report endpoint, covered above.)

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
async fn heard_text_receipt_identity_includes_the_surface_filter() {
    let (app, _) = app_with_state();
    let at = savi_core::event::now_ms();
    let body = |only: serde_json::Value| {
        serde_json::json!({
            "eventId":"filtered",
                "lang":"es",
                "text":"el gato",
                "occurredAtMs":at,
                "onlySurfaces":only,
        })
    };
    let (status, first) = send(
        &app,
        post("/v2/events/heard", body(serde_json::json!(["GATO"]))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["lemmas"], 1);
    // The same filter, however it is spelled, is a retry; a different one is
    // not.
    assert_eq!(
        send(
            &app,
            post("/v2/events/heard", body(serde_json::json!(["gato"])))
        )
        .await,
        (StatusCode::OK, first)
    );
    assert_eq!(
        send(
            &app,
            post("/v2/events/heard", body(serde_json::json!(["el"])))
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
}

#[tokio::test]
async fn heard_retry_window_discards_expired_and_rejects_bad_timestamps() {
    let (app, state) = app_with_state();
    let now = savi_core::event::now_ms();
    for (at, expected) in [
        (serde_json::Value::Null, StatusCode::BAD_REQUEST),
        (serde_json::json!(now - 31 * 86_400_000), StatusCode::OK),
        (serde_json::json!(now + 600_000), StatusCode::BAD_REQUEST),
    ] {
        let body = serde_json::json!({
            "eventId":"expired-retry",
            "lang":"es",
            "text":"gato",
            "occurredAtMs":at
        });
        let (status, result) = send(&app, post("/v2/events/heard", body)).await;
        assert_eq!(status, expected);
        if status == StatusCode::OK {
            assert_eq!(
                result,
                serde_json::json!({
                    "lemmas":0,
                    "eventId":"expired-retry",
                    "expired":true
                })
            );
        }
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
async fn heard_text_event_id_retries_do_not_count_as_new_listens() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    let payload = serde_json::json!({
        "eventId": "a456acfc-a45f-4aa2-9365-171a6d0b7d51",
        "lang": "es", "text": "gato gato", "source": "episode:qa:line:1",
        "occurredAtMs": savi_core::event::now_ms(),
    });
    let (status, first) =
        send(&app, post("/v2/events/heard", payload.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["lemmas"], 2, "Repeated words in one line still count");
    // A fresh router models a retry on another server process after a lost
    // reply.
    let (restarted, _) = app_sharing(store.clone());
    let (status, retry) =
        send(&restarted, post("/v2/events/heard", payload.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(retry, first);
    use savi_cloud::store::Store;
    assert_eq!(store.streams("leon", "es").await.unwrap().0.len(), 2);

    let mut next_listen = payload;
    next_listen["eventId"] =
        serde_json::json!("5cc9751d-7924-43e7-bb84-e9e0a15d8fa5");
    assert_eq!(
        send(&app, post("/v2/events/heard", next_listen)).await.0,
        StatusCode::OK
    );
    assert_eq!(store.streams("leon", "es").await.unwrap().0.len(), 4);
}

#[tokio::test]
async fn heard_text_receipts_are_account_scoped_and_reject_changed_payloads() {
    let (app, state) = app_with_state();
    let payload = serde_json::json!({
        "eventId":"q-fixture-1",
         "lang":"es",
         "text":"gato",
        "occurredAtMs":savi_core::event::now_ms()
    });
    let (a, b) = tokio::join!(
        send(&app, post("/v2/events/heard", payload.clone())),
        send(&app, post("/v2/events/heard", payload.clone())),
    );
    assert_eq!(a.0, StatusCode::OK);
    assert_eq!(a, b);
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 1);
    let mut other = post("/v2/events/heard", payload.clone());
    other
        .headers_mut()
        .insert(header::AUTHORIZATION, "Bearer dev:other".parse().unwrap());
    assert_eq!(send(&app, other).await.0, StatusCode::OK);
    assert_eq!(state.store.streams("other", "es").await.unwrap().0.len(), 1);
    for (field, value) in [
        ("text", serde_json::json!("perro")),
        ("lang", serde_json::json!("en")),
        ("source", serde_json::json!("another-source")),
        (
            "occurredAtMs",
            serde_json::json!(savi_core::event::now_ms() - 1000),
        ),
        ("encounterContext", serde_json::json!("review_audio")),
        ("focusSurface", serde_json::json!("gato")),
        ("focusContext", serde_json::json!("review_audio")),
    ] {
        let mut changed = payload.clone();
        changed[field] = value;
        assert_eq!(
            send(&app, post("/v2/events/heard", changed)).await.0,
            StatusCode::CONFLICT,
            "{field}"
        );
    }
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 1);
}

#[tokio::test]
async fn heard_text_receipt_hash_normalizes_wire_defaults_not_sentence_content()
{
    let (app, state) = app_with_state();
    let at = savi_core::event::now_ms();
    let first = serde_json::json!({
        "eventId":"normalized",
        "lang":"es-MX",
        "text":"gato",
        "focusSurface":"GATO",
        "occurredAtMs":at
    });
    let (status, expected) = send(&app, post("/v2/events/heard", first)).await;
    assert_eq!(status, StatusCode::OK);
    let retry = serde_json::json!({"text":"gato",
        "lang":"es",
        "eventId":"normalized",
        "encounterContext":"bare",
            "focusSurface":"gato",
            "focusContext":null,
            "source":null,
        "occurredAtMs":at});
    assert_eq!(
        send(&app, post("/v2/events/heard", retry)).await,
        (StatusCode::OK, expected)
    );
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 1);
}

#[tokio::test]
async fn heard_receipt_ingest_refreshes_reports_but_replays_do_not_rebuild() {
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
async fn heard_text_receipts_validate_ids_and_preserve_legacy_clients() {
    let (app, state) = app_with_state();
    for id in [
        String::new(),
        " ".into(),
        "a".repeat(129),
        "bad/id".into(),
        "bad\n".into(),
    ] {
        let payload = serde_json::json!({
            "eventId":id,
            "lang":"es",
            "text":"gato",
            "occurredAtMs":savi_core::event::now_ms()
        });
        assert_eq!(
            send(&app, post("/v2/events/heard", payload)).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    assert!(state
        .store
        .streams("leon", "es")
        .await
        .unwrap()
        .0
        .is_empty());
    for event_id in [None, Some(serde_json::Value::Null)] {
        let mut payload = serde_json::json!({
            "lang":"es",
            "text":"gato",
            "occurredAtMs":savi_core::event::now_ms()
        });
        if let Some(id) = event_id {
            payload["eventId"] = id;
        }
        for _ in 0..2 {
            let (status, result) =
                send(&app, post("/v2/events/heard", payload.clone())).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(result, serde_json::json!({"lemmas":1}));
        }
    }
    assert_eq!(state.store.streams("leon", "es").await.unwrap().0.len(), 4);
    let empty = serde_json::json!({
        "eventId":"empty-analysis",
        "lang":"xx",
        "text":"gato",
        "occurredAtMs":savi_core::event::now_ms()
    });
    for _ in 0..2 {
        assert_eq!(
            send(&app, post("/v2/events/heard", empty.clone())).await.1,
            serde_json::json!({"lemmas":0,"eventId":"empty-analysis"})
        );
    }
    let mut changed = empty;
    changed["lang"] = serde_json::json!("es");
    assert_eq!(
        send(&app, post("/v2/events/heard", changed)).await.0,
        StatusCode::CONFLICT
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

/// Two Spanish glossed encounters far in the past — both words are due.
fn seed_review_batch() -> serde_json::Value {
    serde_json::json!({
        "encounters": [
            {"id":"g1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "encounterContext":"glossed",
                 "gloss":"cloud",
                 "occurredAtMs": T0 + 1000,
                 "createdAtMs": T0 + 1000},
            {"id":"g2",
                "lang":"es",
                "surface":"llevar",
                "reading":null,
                "pos":null,
                "source":null,
             "encounterContext":"glossed",
                 "gloss":"to carry",
                 "occurredAtMs": T0 + 2000,
             "createdAtMs": T0 + 2000}
        ]
    })
}

#[tokio::test]
async fn review_session_serves_urgency_ranked_cards_with_stored_labels() {
    let app = app();
    let (status, body) =
        send(&app, post("/v2/events", seed_review_batch())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let (status, session) =
        send(&app, get("/v2/review/es/session?size=10")).await;
    assert_eq!(status, StatusCode::OK, "body: {session}");
    let cards = session["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 2, "both due words selected: {session}");
    assert!(session["backlogSize"].as_u64().unwrap() >= 2);
    assert!(session["throughputPerDay"].as_f64().unwrap() > 0.0);
    for card in cards {
        assert_eq!(card["direction"], "comprehension");
        let senses = card["senses"].as_array().unwrap();
        assert_eq!(senses.len(), 1);
        assert_eq!(
            senses[0]["generated"], false,
            "stored label, not AI: {card}"
        );
        assert!(!senses[0]["gloss"].as_str().unwrap().is_empty());
        assert!(
            senses[0]["retrievability"].as_f64().unwrap() < 0.9,
            "due card"
        );
    }
    let glosses: Vec<&str> = cards
        .iter()
        .map(|c| c["senses"][0]["gloss"].as_str().unwrap())
        .collect();
    assert!(
        glosses.contains(&"cloud") && glosses.contains(&"to carry"),
        "{session}"
    );

    // Production mode serves the same pairs in the other direction; an
    // unknown mode is a 400.
    let (status, prod) =
        send(&app, get("/v2/review/es/session?size=10&mode=production")).await;
    assert_eq!(status, StatusCode::OK, "body: {prod}");
    assert_eq!(prod["cards"].as_array().unwrap().len(), 2);
    assert_eq!(prod["cards"][0]["direction"], "production");
    let (status, _) =
        send(&app, get("/v2/review/es/session?mode=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn review_ratings_ingest_and_raise_proficiency() {
    let app = app();
    send(&app, post("/v2/events", seed_review_batch())).await;

    let (_, before) = send(&app, get("/v2/words/es/proficiency")).await;
    let p_before = before["proficiency"]["nube"].as_f64().unwrap();
    assert!(p_before < 0.9, "long-unseen word is weak: {before}");

    // Rate nube Good just now (client-generated UUID + paired review-context
    // encounter, exactly what the UI's offline queue sends).
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let batch = serde_json::json!({
        "encounters": [
            {"id":"re1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":Some("review:session"),
             "encounterContext":"review_comprehension",
                 "gloss":"cloud",
                 "occurredAtMs":now,
             "createdAtMs":now}
        ],
        "reviews": [
            {"id":"r1",
                "lang":"es",
                "lemma":"nube",
                "senseKey":"cloud",
                "gloss":"cloud",
             "direction":"comprehension",
                 "rating":3,
                 "occurredAtMs":now,
             "createdAtMs":now}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["stored"], 2);

    let (_, after) = send(&app, get("/v2/words/es/proficiency")).await;
    let p_after = after["proficiency"]["nube"].as_f64().unwrap();
    assert!(
        p_after > p_before,
        "rating must raise proficiency: {p_before} → {p_after}"
    );
    assert!(p_after > 0.9, "just-reviewed word is fresh: {after}");
}

#[tokio::test]
async fn review_overview_histogram_covers_all_candidates() {
    let app = app();
    send(&app, post("/v2/events", seed_review_batch())).await;

    let (status, body) = send(&app, get("/v2/review/es/overview")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["backlogSize"], 2);
    let total: u64 = body["histogram"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["count"].as_u64().unwrap())
        .sum();
    assert_eq!(total, 2, "every candidate lands in a bin: {body}");

    // Auth required like every other read endpoint.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/review/es/overview")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn info_reports_version_and_build_stamp_without_auth() {
    let app = app();
    let req = Request::builder()
        .uri("/v2/info")
        .body(Body::empty())
        .unwrap();
    let (status, json) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json["service"], "savi-cloud");
    assert_eq!(json["capabilities"]["heardReceiptsV1"], true);
    assert_eq!(json["capabilities"]["heardOnceV1"], true);
    assert_eq!(json["version"], env!("CARGO_PKG_VERSION"));
    // Build stamps always present (fall back to "unknown", never empty).
    assert!(!json["gitSha"].as_str().unwrap().is_empty());
    assert!(!json["builtAt"].as_str().unwrap().is_empty());
}

// ── Engaged learning time (SV-21) ───────────────────────────────────────────

const T0: i64 = 1_753_189_200_000; // a 15-minute bucket boundary in UTC

fn session(
    id: &str,
    kind: &str,
    started_at_ms: i64,
    engaged_ms: i64,
) -> serde_json::Value {
    serde_json::json!({
        "id": id,
        "kind": kind,
        "lang": "es",
        "source": "watch:netflix:80209013",
        "engagedMs": engaged_ms,
        "startedAtMs": started_at_ms,
        "endedAtMs": started_at_ms + engaged_ms,
        "tzOffsetMin": -180,
        "createdAtMs": started_at_ms + engaged_ms,
    })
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

use savi_cloud::posters::{FakePosters, PosterMatch, PosterState};

fn poster_app(provider: Arc<FakePosters>) -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: Some(PosterState::from_parts("test-token", provider)),
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

fn a_match() -> PosterMatch {
    PosterMatch {
        title: Some("Go! Live Your Way".into()),
        year: Some(2019),
        poster_path: Some("/abc.jpg".into()),
        backdrop_path: Some("/def.jpg".into()),
        tmdb_id: 87654,
        kind: "tv",
    }
}

#[tokio::test]
async fn posters_answer_501_when_no_token_is_configured() {
    // The client falls back to its generated tile on this, which is exactly
    // why the tile was built before the lookup.
    let (status, _) =
        send(&app(), get("/v2/posters?showKey=netflix:1&title=Whatever")).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn posters_return_a_cdn_url_never_bytes() {
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake);

    let (status, body) = send(
        &app,
        get(concat!(
            "/v2/posters?showKey=netflix:80209013",
            "&title=Go%21%20Live%20Your%20Way"
        )),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["posterUrl"], "https://image.tmdb.org/t/p/w500/abc.jpg");
    assert_eq!(
        body["backdropUrl"],
        "https://image.tmdb.org/t/p/w500/def.jpg"
    );
    assert_eq!(body["title"], "Go! Live Your Way");
    assert_eq!(body["year"], 2019);
}

#[tokio::test]
async fn a_cached_hit_does_not_query_upstream_again() {
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;

    assert_eq!(
        fake.queries().len(),
        1,
        "the grid renders often; TMDB is asked once"
    );
}

#[tokio::test]
async fn a_miss_is_cached_so_an_unmatched_show_stops_re_querying() {
    // Without negative caching, a show TMDB has never heard of would hit the
    // upstream on every render of the grid, forever.
    let fake = Arc::new(FakePosters::new().with_miss("Some Home Video"));
    let app = poster_app(fake.clone());
    let uri = concat!(
        "/v2/posters?showKey=name:some%20home%20video",
        "&title=Some%20Home%20Video"
    );

    let (status, body) = send(&app, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["posterUrl"].is_null());

    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 1);
}

#[tokio::test]
async fn an_upstream_failure_is_not_cached_as_a_miss() {
    // The distinction that matters: caching a transient 500 as a miss would
    // suppress retries for a week over a blip.
    let fake = Arc::new(FakePosters::new().failing(503));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    let (status, body) = send(&app, get(uri)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "the grid still renders; artwork is optional"
    );
    assert!(body["posterUrl"].is_null());

    send(&app, get(uri)).await;
    assert_eq!(
        fake.queries().len(),
        2,
        "the next render retries rather than serving a cached failure"
    );
}

#[tokio::test]
async fn posters_require_auth_and_reject_a_blank_query() {
    let fake = Arc::new(FakePosters::new());
    let app = poster_app(fake);

    let unauthed = Request::builder()
        .uri("/v2/posters?showKey=netflix:1&title=X")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _) = send(&app, get("/v2/posters?showKey=&title=X")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_cache_is_shared_across_users() {
    // A poster is a fact about the show, so one lookup serves everyone.
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    send(&app, get(uri)).await;
    let other = Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .body(Body::empty())
        .unwrap();
    let (status, body) = send(&app, other).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["posterUrl"], "https://image.tmdb.org/t/p/w500/abc.jpg");
    assert_eq!(fake.queries().len(), 1);
}

// ── Lexical coverage by frequency band (SV-22) ──────────────────────────────

#[tokio::test]
async fn distribution_bands_the_users_words_against_the_frequency_list() {
    let app = app();

    // Meet a very common word twice (→ WordBox), mark another known.
    let enc = |id: &str, surface: &str, at: i64| {
        serde_json::json!({
            "id": id,
                 "lang": "es",
                 "surface": surface,
                 "reading": null,
                 "pos": null,
            "source": null, "occurredAtMs": at, "createdAtMs": at
        })
    };
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [
                    enc("e1", "casa", 1), enc("e2", "casa", 2),
                    enc("e3", "hormonales", 3),
                ]
            }),
        ),
    )
    .await;

    let (status, body) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(status, StatusCode::OK);

    let bands = body["bands"].as_array().unwrap();
    assert!(!bands.is_empty(), "Spanish ships a frequency list");
    assert_eq!(bands[0]["band"], 1);
    assert_eq!(bands[0]["label"], "1–1000");

    // The denominator is the band's REAL size, not 1000: function words are
    // filtered out of the bands entirely.
    let total = bands[0]["total"].as_u64().unwrap();
    assert!(
        total > 0 && total < 1000,
        "band 1 held {total} reportable lemmas"
    );

    // Every band accounts for its own size exactly.
    for b in bands {
        let seen = b["known"].as_u64().unwrap()
            + b["wordBox"].as_u64().unwrap()
            + b["new"].as_u64().unwrap();
        let untracked = b["untracked"].as_u64().unwrap();
        assert!(
            seen + untracked >= b["total"].as_u64().unwrap(),
            "band {} does not account for its lemmas",
            b["band"]
        );
    }

    // Something the user actually met is banked somewhere.
    let banded: u64 = bands
        .iter()
        .map(|b| b["wordBox"].as_u64().unwrap() + b["new"].as_u64().unwrap())
        .sum();
    let off = body["offList"]["wordBox"].as_u64().unwrap()
        + body["offList"]["new"].as_u64().unwrap();
    assert!(
        banded + off >= 2,
        "the encountered lemmas must appear somewhere"
    );

    // Semantic domains describe the SAME vocabulary as the bands above.
    let senses = body["supersenses"].as_array().unwrap();
    assert!(!senses.is_empty(), "Spanish ships a supersense map");
    for d in senses {
        let domain = d["domain"].as_str().unwrap();
        assert!(
            domain.contains('.'),
            "{domain} should be a WordNet lexicographer file"
        );
        // The label is what the UI shows — no POS prefix, capitalised.
        let label = d["label"].as_str().unwrap();
        assert!(!label.contains('.'), "{label} still carries its POS prefix");
        assert!(label.chars().next().unwrap().is_uppercase());
    }
    // Commonest first.
    let totals: Vec<u64> = senses
        .iter()
        .map(|d| {
            d["known"].as_u64().unwrap()
                + d["wordBox"].as_u64().unwrap()
                + d["new"].as_u64().unwrap()
        })
        .collect();
    assert!(
        totals.windows(2).all(|w| w[0] >= w[1]),
        "domains must be ordered by size"
    );
}

#[tokio::test]
async fn distribution_agrees_with_the_words_report_about_buckets() {
    // Both screens run the same buckets_over projection; if they ever diverge,
    // a word would read as Known on one page and New on the other.
    let app = app();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "actions": [{
                    "id": "a1",
                         "kind": "marked_known",
                         "lang": "es",
                         "lemma": "casa",
                    "pos": null, "source": null, "intervalDays": null,
                    "occurredAtMs": T0 + 1, "createdAtMs": T0 + 1
                }]
            }),
        ),
    )
    .await;

    let (_, dist) = send(&app, get("/v2/words/es/distribution")).await;
    let known: u64 = dist["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["known"].as_u64().unwrap())
        .sum::<u64>()
        + dist["offList"]["known"].as_u64().unwrap();
    assert_eq!(known, 1, "the marked-known lemma is counted exactly once");

    // …and the report still excludes it, as it always has.
    let (_, report) = send(&app, get("/v2/words/es/report")).await;
    let in_report = report["new"].as_array().unwrap().len()
        + report["wordBox"].as_array().unwrap().len();
    assert_eq!(in_report, 0, "Known is excluded from the report");
}

#[tokio::test]
async fn japanese_distribution_uses_real_frequency_bands() {
    let app = app();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "ja-frequency-1", "lang": "ja", "surface": "手術",
                    "reading": null, "pos": null, "source": null,
                    "occurredAtMs": T0 + 1, "createdAtMs": T0 + 1
                }]
            }),
        ),
    )
    .await;

    let (status, body) = send(&app, get("/v2/words/ja/distribution")).await;
    assert_eq!(status, StatusCode::OK);
    let bands = body["bands"].as_array().expect("bands array");
    assert!(!bands.is_empty(), "Japanese ships a frequency list");
    assert!(bands[0]["total"].as_u64().unwrap_or_default() > 0);
    let banded_new: u64 = bands
        .iter()
        .map(|band| band["new"].as_u64().unwrap_or_default())
        .sum();
    assert_eq!(
        banded_new, 1,
        "the tracked Japanese lemma lands in a real frequency band"
    );
    assert_eq!(body["offList"]["new"], 0);
}

#[tokio::test]
async fn distribution_is_501_for_a_language_with_no_frequency_list() {
    // English has an analyzer but no shipped coverage denominator.
    let (status, _) = send(&app(), get("/v2/words/en/distribution")).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn distribution_requires_auth() {
    let unauthed = Request::builder()
        .uri("/v2/words/es/distribution")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app(), unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn flashcards_move_the_coverage_chart() {
    // The founder's report: a finished session left "known" at 0. Buckets
    // classify on EXPLICIT evidence only (marked_known / mature Anki), so no
    // amount of rating could ever move the chart. Reviews now overlay at read
    // time, using ANKI'S MATURITY LINE — every sense at stability >= 21 days,
    // which under FSRS-4.5 at 0.9 retention is exactly Anki's `interval >= 21d`
    // and the same threshold an imported Anki card must clear. Both roads into
    // Known therefore mean the same thing.
    let app = app();

    // Key the review event on whatever lemma the analyzer produces for the
    // surface, so both sides of the join agree.
    let analyzer = AnalyzerRegistry::new().get("es").expect("es analyzer");
    let lemma = analyzer
        .reportable_lemmas("gato")
        .into_iter()
        .next()
        .expect("gato is reportable")
        .lemma;

    let known_total = |body: &serde_json::Value| -> u64 {
        body["bands"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["known"].as_u64().unwrap())
            .sum::<u64>()
            + body["offList"]["known"].as_u64().unwrap()
    };

    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    // 1. A passive exposure is not knowledge, however it is timed.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "e-old",
                         "lang": "es",
                         "surface": "gato",
                         "reading": null,
                    "pos": null, "source": null,
                    "occurredAtMs": now - 60 * DAY,
                     "createdAtMs": now - 60 * DAY
                }]
            }),
        ),
    )
    .await;
    let (_, stale) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(known_total(&stale), 0, "a glance is not knowledge");

    // 2. ONE rating is not enough either — Easy seeds ~13 days of stability,
    //    short of the 21-day line. This is the honest part of the new rule.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "reviews": [{
                    "id": "r1", "lang": "es", "lemma": lemma, "senseKey": "cat",
                    "gloss": "cat", "direction": "comprehension", "rating": 4,
                    "occurredAtMs": now - 40 * DAY,
                     "createdAtMs": now - 40 * DAY
                }]
            }),
        ),
    )
    .await;
    let (_, once) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(
        known_total(&once),
        0,
        "one Easy is ~13d of stability, not 21"
    );

    // 3. Successful reviews SPACED OUT grow stability past the line, and the
    //    chart moves — the thing the founder saw fail.
    for (i, at) in [now - 20 * DAY, now - 5 * DAY].into_iter().enumerate() {
        send(
            &app,
            post(
                "/v2/events",
                serde_json::json!({
                    "reviews": [{
                        "id": format!("r{}",
                             i + 2), "lang": "es", "lemma": lemma,
                        "senseKey": "cat", "gloss": "cat",
                        "direction": "comprehension", "rating": 4,
                        "occurredAtMs": at, "createdAtMs": at
                    }]
                }),
            ),
        )
        .await;
    }
    let (_, matured) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(
        known_total(&matured),
        1,
        "spaced successful reviews mature the word"
    );
}

#[tokio::test]
async fn a_just_seen_word_is_not_known() {
    // The trap the maturity rule exists to avoid. A word encountered moments
    // ago has ~full retrievability, so the first implementation of this
    // overlay called it "known" and then un-called it a day later. Knowing a
    // word is a durable property; being able to recall it right now is not.
    let app = app();
    let now = savi_core::event::now_ms();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "e-fresh",
                         "lang": "es",
                         "surface": "gato",
                         "reading": null,
                    "pos": null, "source": null,
                    "occurredAtMs": now - 60_000, "createdAtMs": now - 60_000
                }]
            }),
        ),
    )
    .await;

    let (_, body) = send(&app, get("/v2/words/es/distribution")).await;
    let known: u64 = body["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["known"].as_u64().unwrap())
        .sum::<u64>()
        + body["offList"]["known"].as_u64().unwrap();
    assert_eq!(
        known, 0,
        "one exposure a minute ago is not three weeks of stability"
    );
}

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

#[tokio::test]
async fn a_cached_miss_is_retried_when_the_title_improves() {
    // Show names arrive late: a capture can store a sanitized folder before
    // the extension reads the real display name. A miss cached against the bad
    // title kept the show blank for a week; a better title is new information.
    let fake = Arc::new(
        FakePosters::new()
            .with_miss("GO Vive a tu manera")
            .with_match("GO! Vive a tu manera", a_match()),
    );
    let app = poster_app(fake.clone());

    let bad_title = concat!(
        "/v2/posters?showKey=netflix:80209013",
        "&title=GO%20Vive%20a%20tu%20manera"
    );
    let (_, first) = send(&app, get(bad_title)).await;
    assert!(first["posterUrl"].is_null(), "the bad title finds nothing");

    // Same show key, better title → immediate re-lookup, not a 7-day wait.
    let (_, second) = send(
        &app,
        get(concat!(
            "/v2/posters?showKey=netflix:80209013",
            "&title=GO%21%20Vive%20a%20tu%20manera"
        )),
    )
    .await;
    assert_eq!(
        second["posterUrl"],
        "https://image.tmdb.org/t/p/w500/abc.jpg"
    );
    assert_eq!(
        fake.queries().len(),
        2,
        "the improved title was actually searched"
    );

    // And the now-successful row is cached: no third lookup.
    let uri = concat!(
        "/v2/posters?showKey=netflix:80209013",
        "&title=GO%21%20Vive%20a%20tu%20manera"
    );
    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 2);
}

#[tokio::test]
async fn a_cached_miss_is_not_retried_for_the_same_title() {
    // The negative cache still has to work, or every grid render re-queries.
    let fake = Arc::new(FakePosters::new().with_miss("Home Video"));
    let app = poster_app(fake.clone());
    let uri = "/v2/posters?showKey=name:home%20video&title=Home%20Video";
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 1);
}

/// Seed a vocabulary with a known shape: 12 lemmas, one exposure each except
/// `黙秘` (three, on three days) and `容疑者` (explicitly marked known).
async fn seed_word_list(app: &axum::Router) {
    let mut encounters = Vec::new();
    // Offsets are rebased onto T0 here so callers can keep writing them as
    // plain "day 1, day 2" values.
    let mut push = |id: &str, surface: &str, at: i64| {
        encounters.push(serde_json::json!({
            "id": id,
                 "lang": "ja",
                 "surface": surface,
                 "reading": null,
                 "pos": null,
            "source": null, "occurredAtMs": T0 + at, "createdAtMs": T0 + at
        }));
    };
    const DAY: i64 = 86_400_000;
    for (i, w) in [
        "容疑者",
        "弁護士",
        "判決",
        "証拠",
        "起訴",
        "供述",
        "拘留",
        "審理",
    ]
    .iter()
    .enumerate()
    {
        push(&format!("w{i}"), w, 1_000 + i as i64 * 1_000);
    }
    push("m1", "黙秘", DAY);
    push("m2", "黙秘", 2 * DAY);
    push("m3", "黙秘", 3 * DAY);

    let batch = serde_json::json!({
        "encounters": encounters,
        "actions": [{
            "id":"k1",
                "kind":"marked_known",
                "lang":"ja",
                "lemma":"容疑者",
                "pos":null,
            "source":null,
                "intervalDays":null,
                "occurredAtMs": T0 + 4 * DAY,
            "createdAtMs": T0 + 4 * DAY
        }]
    });
    let (status, body) = send(app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
}

fn lemmas(v: &serde_json::Value) -> Vec<String> {
    v["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["lemma"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn word_list_pages_without_losing_or_repeating_a_row() {
    // The property staged loading depends on: page 2 must continue page 1
    // exactly. Without a total order on the sort key, rows that tie can swap
    // between requests and the reader sees one twice and another never.
    let app = app();
    seed_word_list(&app).await;

    let (status, first) =
        send(&app, get("/v2/words/ja/list?limit=4&offset=0")).await;
    assert_eq!(status, StatusCode::OK, "body: {first}");
    let total = first["total"].as_u64().unwrap();
    assert!(
        total >= 9,
        "seeded vocabulary should be present, got {total}"
    );
    assert_eq!(
        first["words"].as_array().unwrap().len(),
        4,
        "limit is honoured"
    );

    let mut seen = lemmas(&first);
    let mut offset = 4;
    while (seen.len() as u64) < total {
        let (_, page) = send(
            &app,
            get(&format!("/v2/words/ja/list?limit=4&offset={offset}")),
        )
        .await;
        seen.extend(lemmas(&page));
        offset += 4;
        assert!(offset < 100, "paging must terminate");
    }
    assert_eq!(seen.len() as u64, total, "every row appears exactly once");
    let unique: std::collections::HashSet<_> = seen.iter().collect();
    assert_eq!(unique.len(), seen.len(), "no row is repeated across pages");

    // Re-requesting page 1 returns the identical page — the whole point.
    let (_, again) =
        send(&app, get("/v2/words/ja/list?limit=4&offset=0")).await;
    assert_eq!(lemmas(&again), lemmas(&first));
}

#[tokio::test]
async fn word_list_rows_carry_the_columns_the_ui_shows() {
    let app = app();
    seed_word_list(&app).await;

    let (_, body) = send(&app, get("/v2/words/ja/list?q=黙秘")).await;
    assert_eq!(body["total"], 1, "search narrows to one lemma: {body}");
    let row = &body["words"][0];
    assert_eq!(row["lemma"], "黙秘");
    assert_eq!(row["bucket"], "word_box");
    assert_eq!(row["exposures"], 3);
    assert_eq!(row["exposureDays"], 3, "three distinct UTC days");
    assert!(row["lastSeenMs"].as_i64().unwrap() > 0);
    assert!(row["proficiency"].as_f64().unwrap() >= 0.0);
    // Encounters seed memory state, so this word IS reviewable and both
    // scheduler columns are populated rather than null.
    assert!(row["urgency"].as_f64().is_some(), "row: {row}");
    assert!(row["dueAtMs"].as_i64().is_some(), "row: {row}");

    // The FSRS trio, all from the governing sense so they describe one card.
    let stability = row["stability"].as_f64().expect("stability");
    let difficulty = row["difficulty"].as_f64().expect("difficulty");
    let retrievability =
        row["retrievability"].as_f64().expect("retrievability");
    assert!(
        stability > 0.0,
        "stability is a positive number of days: {stability}"
    );
    assert!(
        (1.0..=10.0).contains(&difficulty),
        "difficulty is 1-10: {difficulty}"
    );
    assert!(
        (0.0..=1.0).contains(&retrievability),
        "retrievability is a probability"
    );
    // Three exposures is not three weeks of stability. Passive encounters DO
    // build toward maturity (see `passive_exposure_reaches_maturity_slowly`),
    // but a handful of them must not, or "known" would mean nothing.
    assert!(
        stability < 21.0,
        "three glances is not three weeks of stability"
    );
}

#[tokio::test]
async fn word_list_filters_by_bucket_including_known() {
    // Known is the bucket `/report` refuses to return, and the reason the list
    // reads `inventory_over` rather than the report.
    let app = app();
    seed_word_list(&app).await;

    let (_, known) =
        send(&app, get("/v2/words/ja/list?bucket=known&limit=50")).await;
    let names = lemmas(&known);
    assert!(
        names.contains(&"容疑者".to_string()),
        "marked-known word is listed: {names:?}"
    );
    for w in known["words"].as_array().unwrap() {
        assert_eq!(w["bucket"], "known");
    }

    let (_, new) =
        send(&app, get("/v2/words/ja/list?bucket=new&limit=50")).await;
    for w in new["words"].as_array().unwrap() {
        assert_eq!(w["bucket"], "new");
    }
    assert!(
        !lemmas(&new).contains(&"黙秘".to_string()),
        "three exposures is not New"
    );

    let (status, _) =
        send(&app, get("/v2/words/ja/list?bucket=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(&app, get("/v2/words/ja/list?sort=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn word_list_sorts_are_real_orderings() {
    let app = app();
    seed_word_list(&app).await;

    let (_, alpha) =
        send(&app, get("/v2/words/ja/list?sort=alpha&limit=50")).await;
    let names = lemmas(&alpha);
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted, "alpha is lexicographic");

    let (_, recent) =
        send(&app, get("/v2/words/ja/list?sort=recent&limit=50")).await;
    let times: Vec<i64> = recent["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["lastSeenMs"].as_i64().unwrap())
        .collect();
    assert!(
        times.windows(2).all(|p| p[0] >= p[1]),
        "recent is newest-first: {times:?}"
    );

    let (_, exposures) =
        send(&app, get("/v2/words/ja/list?sort=exposures&limit=50")).await;
    assert_eq!(lemmas(&exposures)[0], "黙秘", "the most-met word leads");

    // Unreviewable words must sort LAST under `urgent`, not first — a null
    // urgency is "no card", not "maximally urgent".
    let (_, urgent) =
        send(&app, get("/v2/words/ja/list?sort=urgent&limit=50")).await;
    let rows = urgent["words"].as_array().unwrap();
    let first_null = rows.iter().position(|w| w["urgency"].is_null());
    if let Some(i) = first_null {
        assert!(
            rows[i..].iter().all(|w| w["urgency"].is_null()),
            "nulls must form the tail, not be interleaved"
        );
    }
}

#[tokio::test]
async fn word_list_is_per_user_and_requires_auth() {
    let app = app();
    seed_word_list(&app).await;

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/words/ja/list")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let other = Request::builder()
        .uri("/v2/words/ja/list")
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .body(Body::empty())
        .unwrap();
    let (status, body) = send(&app, other).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["total"], 0,
        "another user's vocabulary is not visible: {body}"
    );
}

/// The gain row for one cutoff, as `(known, wordBox, new)`.
fn gain_at(summary: &serde_json::Value, from_ms: i64) -> (u64, u64, u64) {
    let row = summary["gains"]
        .as_array()
        .expect("gains array")
        .iter()
        .find(|g| g["fromMs"] == from_ms)
        .unwrap_or_else(|| panic!("no window from {from_ms} in {summary}"));
    (
        row["known"].as_u64().unwrap(),
        row["wordBox"].as_u64().unwrap(),
        row["new"].as_u64().unwrap(),
    )
}

#[tokio::test]
async fn distribution_summary_counts_the_whole_vocabulary() {
    // The Words tab's headline row, the counterpart of Learning Time's
    // Total/Streak strip. It counts over the WHOLE vocabulary, not just the
    // banded part — a word too rare for the frequency list is still a word you
    // know, and a summary that quietly excluded it would contradict the word
    // list underneath it.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let batch = serde_json::json!({
        "encounters": [
            {"id":"o1",
                "lang":"es",
                "surface":"banco",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 200 * DAY, "createdAtMs": now - 200 * DAY},
            {"id":"o2",
                "lang":"es",
                "surface":"banco",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 199 * DAY, "createdAtMs": now - 199 * DAY},
            {"id":"o3",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 150 * DAY, "createdAtMs": now - 150 * DAY},
            {"id":"n1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 2 * DAY, "createdAtMs": now - 2 * DAY}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, dist) = send(&app, get("/v2/words/es/distribution")).await;
    let s = &dist["summary"];
    assert_eq!(s["tracked"], 3, "three distinct lemmas: {s}");
    assert_eq!(s["wordBox"], 1, "banco has two exposures");
    assert_eq!(s["new"], 2, "perro and nube have one each");
    assert_eq!(
        s["known"], 0,
        "passive exposure this sparse is not maturity"
    );

    // The counts must agree with the word list, or the summary is lying about
    // the rows directly beneath it.
    let (_, list) = send(&app, get("/v2/words/es/list?limit=200")).await;
    assert_eq!(list["total"], s["tracked"]);
}

#[tokio::test]
async fn gains_report_bucket_ENTRIES_across_every_window() {
    // The gains row (founder request): "new known / learning / seen once in
    // the selected period", with 1d/7d/30d/90d all served in one response so
    // the selector needs no refetch.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // "perro": met twice long ago → word_box, and unchanged since. Movement
    // in NO window, which is the property a membership-based count gets wrong.
    // "nube": first met 3 days ago → entered `new` inside 7d but not 1d.
    let batch = serde_json::json!({
        "encounters": [
            {"id":"p1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 200 * DAY, "createdAtMs": now - 200 * DAY},
            {"id":"p2",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 199 * DAY, "createdAtMs": now - 199 * DAY},
            {"id":"n1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 3 * DAY, "createdAtMs": now - 3 * DAY}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    // Explicit cutoffs, as a real client sends: local midnights it computed.
    let cutoffs = [now - DAY, now - 7 * DAY, now - 30 * DAY, now - 90 * DAY];
    let joined = cutoffs
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(
        s["gains"].as_array().unwrap().len(),
        4,
        "every window ships in one response: {s}"
    );

    let at = |days: i64| gain_at(s, now - days * DAY);
    assert_eq!(at(1), (0, 0, 0), "nothing moved today");
    assert_eq!(at(7), (0, 0, 1), "nube entered `new` three days ago");
    assert_eq!(at(30), (0, 0, 1));
    // perro settled into word_box 200 days ago, so even the widest window here
    // sees no movement for it — membership would have counted it every time.
    assert_eq!(at(90), (0, 0, 1), "perro has not MOVED in 90 days");

    // Now meet nube a second time: it LEAVES `new` and ENTERS word_box. It
    // must count once, as learning — not twice, and not as `new` any more.
    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"n2",
                        "lang":"es",
                        "surface":"nube",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - 3600_000,
                     "createdAtMs": now - 3600_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &after["summary"];
    let at = |days: i64| gain_at(s, now - days * DAY);
    assert_eq!(at(1), (0, 1, 0), "moved to learning within the day");
    assert_eq!(at(7), (0, 1, 0), "counted once, as its CURRENT bucket");
}

#[tokio::test]
async fn a_long_ago_graduation_is_not_counted_as_this_weeks_progress() {
    // The gain figure compares two runs of the FULL bucket rule. An earlier
    // version compared today's (explicit evidence ∪ mature) against the
    // window start's (mature only), so a word marked known years ago counted
    // as newly known every single week — a progress number that congratulated
    // the user for standing still.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let batch = serde_json::json!({
        "encounters": [{
            "id":"e1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 400 * DAY, "createdAtMs": now - 400 * DAY
        }],
        "actions": [{
            "id":"mk-old",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 300 * DAY, "createdAtMs": now - 300 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let joined = [1i64, 7, 30, 90]
        .iter()
        .map(|d| (now - d * DAY).to_string())
        .collect::<Vec<_>>()
        .join(",");
    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(s["known"], 1, "still known, of course");
    for days in [1, 7, 30, 90] {
        assert_eq!(
            gain_at(s, now - days * DAY),
            (0, 0, 0),
            "learned 300 days ago, not in {days}d: {s}"
        );
    }
}

#[tokio::test]
async fn gains_measure_from_the_cutoffs_the_client_asks_for() {
    // The founder saw "yesterday's data" under a chip labelled Today. The
    // windows were `now - days*24h` — ROLLING hours — so at 23:00 the "today"
    // window reached back into yesterday evening. A local day is a calendar
    // fact and this server does no calendar arithmetic, so the client now
    // computes its own local midnights and sends them.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // A word met 20 hours ago: inside a rolling 24h window, OUTSIDE a local
    // day that began 6 hours ago. That difference is the whole bug.
    let midnight = now - 6 * 3_600_000;
    let batch = serde_json::json!({
        "encounters": [{
            "id":"y1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 20 * 3_600_000,
             "createdAtMs": now - 20 * 3_600_000
        }]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={midnight}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(
        s["gains"].as_array().unwrap().len(),
        1,
        "one cutoff asked, one returned"
    );
    assert_eq!(
        gain_at(s, midnight),
        (0, 0, 0),
        "yesterday evening is not today"
    );

    // The rolling window would have counted it — proving the two differ, so
    // the test isn't vacuous.
    let (_, rolling) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - DAY
        )),
    )
    .await;
    assert_eq!(gain_at(&rolling["summary"], now - DAY), (0, 0, 1));
}

#[tokio::test]
async fn gains_accept_several_cutoffs_and_echo_each_one_back() {
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let cutoffs = [now - DAY, now - 7 * DAY, now - 30 * DAY, now - 90 * DAY];
    let joined = cutoffs
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let (status, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let rows = dist["summary"]["gains"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    // Echoed verbatim and in order: the client matches rows to its own labels
    // by this field, so a reordered or rounded value would mislabel the UI.
    for (row, expected) in rows.iter().zip(cutoffs) {
        assert_eq!(row["fromMs"], expected);
    }

    let (status, _) =
        send(&app, get("/v2/words/es/distribution?gainsFrom=notanumber")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// The Words tab's cost, and what SV-26's fold cache never covered.
///
/// `deck_cache` caches the FOLD; the distribution's gains row is four bucket
/// maps at PAST cutoffs, which current state cannot answer — so it refetched
/// the user's entire event log on EVERY request. Two of them per tab open
/// (`<React.StrictMode>` mounts `CoverageBands` twice), 41,333 events each,
/// 22.8s and 27.4s on the founder's link.
///
/// Asserted on the BUILD COUNT, not the response bodies: a correct uncached
/// implementation returns identical bodies, so comparing them proves nothing.
#[tokio::test]
async fn repeating_a_distribution_request_reuses_the_first_build() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let seed = serde_json::json!({
        "encounters": [{
            "id":"c1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", seed)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);
    let (_, first) = send(&app, get(&uri)).await;
    let (_, second) = send(&app, get(&uri)).await;

    assert_eq!(first, second, "the same request must answer the same thing");
    assert_eq!(
        state.distribution_builds("leon", "es"),
        1,
        "the second request must reuse the first build, not repeat it"
    );
}

/// …but the cache must never outlive the fold underneath it. It is stamped
/// with `(folded_through_seq, folded_rows)`, so an ingest that moves either
/// one is a MISS — no TTL, no window in which the Words tab shows numbers the
/// word list disagrees with.
#[tokio::test]
async fn an_ingest_invalidates_the_cached_distribution() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);

    let (_, before) = send(&app, get(&uri)).await;
    assert_eq!(before["summary"]["tracked"], 0);

    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"c2",
                        "lang":"es",
                        "surface":"nube",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(&app, get(&uri)).await;
    assert_eq!(
        after["summary"]["tracked"], 1,
        "a cached response must not outlive its fold"
    );
    assert_eq!(
        state.distribution_builds("leon", "es"),
        2,
        "the new fold forces a rebuild"
    );
}

/// Different cutoffs are different questions. Caching on `(user, lang)` alone
/// would answer a 90-day request with a 7-day row.
#[tokio::test]
async fn different_gain_cutoffs_are_cached_separately() {
    let (app, _) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let seed = serde_json::json!({
        "encounters": [{
            "id":"c3",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    send(&app, post("/v2/events", seed)).await;

    let (_, week) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - 7 * DAY
        )),
    )
    .await;
    let (_, quarter) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - 90 * DAY
        )),
    )
    .await;

    assert_eq!(
        gain_at(&week["summary"], now - 7 * DAY),
        (0, 0, 0),
        "met 10 days ago"
    );
    assert_eq!(
        gain_at(&quarter["summary"], now - 90 * DAY),
        (0, 0, 1),
        "inside 90 days"
    );
}

/// The gains row no longer replays the log — it reads WHEN each lemma entered
/// its bucket, recorded during the fold (SV-26). That makes the delta path's
/// ordering guard load-bearing for ACTIONS, which it never was before: a
/// backdated `marked_known` folded in last moves no maximum, so it records no
/// transition and the word keeps the wrong entry instant.
///
/// A device that was offline pushes exactly such a batch.
#[tokio::test]
async fn a_backdated_action_forces_a_rebuild_rather_than_a_misdated_entry() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // Marked known 10 days ago, ingested and folded.
    let recent = serde_json::json!({
        "actions": [{
            "id":"mk-recent",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", recent)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    let uri = |from: i64| format!("/v2/words/es/distribution?gainsFrom={from}");
    let (_, fresh) = send(&app, get(&uri(now - 30 * DAY))).await;
    assert_eq!(
        gain_at(&fresh["summary"], now - 30 * DAY),
        (1, 0, 0),
        "marked 10 days ago"
    );
    let folds_before = state.deck_cache.full_folds("leon", "es");

    // Now a device that was offline pushes the SAME word marked known 200 days
    // ago — backdated well behind everything already folded.
    let backdated = serde_json::json!({
        "actions": [{
            "id":"mk-old",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 200 * DAY, "createdAtMs": now
        }]
    });
    let (status, _) = send(&app, post("/v2/events", backdated)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(&app, get(&uri(now - 30 * DAY))).await;
    assert!(
        state.deck_cache.full_folds("leon", "es") > folds_before,
        "a backdated action must force a full re-fold, not a delta"
    );
    assert_eq!(
        gain_at(&after["summary"], now - 30 * DAY),
        (0, 0, 0),
        "the true history has it known for 200 days — no gain inside 30"
    );
}

/// A stale-but-unchanged fold must be revalidated WITHOUT fetching events.
///
/// The warm read is the commonest read: the 60-second TTL lapses far more often
/// than the log moves, and an ingest in ANY language marks every language dirty
/// (invalidation is per-user, because a batch may span languages). Both land
/// here. Answering "has anything changed?" used to mean calling `streams_since`
/// — every new event plus a three-table `COUNT(*)`, five sequential round trips
/// to discover nothing had happened, ~1.9s of pure latency on a 299ms link.
///
/// Asserted on store calls, not on the body: a correct implementation that
/// fetched everything returns exactly the same JSON.
#[tokio::test]
async fn revalidating_an_unchanged_fold_fetches_no_events() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"w1",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    send(&app, get("/v2/words/es/report")).await; // folds
    let fetches = store.streams_since_calls();
    assert!(
        fetches > 0,
        "the first fold must have fetched — else this proves nothing"
    );

    // A JAPANESE ingest. It stores rows, so it invalidates this user — every
    // language — but nothing about `es` has changed.
    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"w2",
                        "lang":"ja",
                        "surface":"猫",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, after) = send(&app, get("/v2/words/es/report")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        store.streams_since_calls(),
        fetches,
        "an unchanged log must be revalidated by the watermark probe alone"
    );
    assert_eq!(
        after["wordBox"].as_array().map(Vec::len),
        Some(0),
        "and still answer correctly"
    );
    assert_eq!(
        after["new"].as_array().map(Vec::len),
        Some(1),
        "perro is still there: {after}"
    );
}

/// …but a log that HAS moved must still be fetched. The probe is an
/// optimisation for the unchanged case, never a reason to serve a stale fold.
#[tokio::test]
async fn revalidating_a_changed_fold_still_fetches_the_new_events() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    let now = savi_core::event::now_ms();

    let enc = |id: &str, at: i64| {
        serde_json::json!({
            "encounters": [{
                "id": id,
                     "lang":"es",
                    "surface":"perro",
                    "reading":null,
                    "pos":null,
                "source":null,"occurredAtMs": at, "createdAtMs": at
            }]
        })
    };
    send(&app, post("/v2/events", enc("c1", now - 86_400_000))).await;
    send(&app, get("/v2/words/es/report")).await;
    let fetches = store.streams_since_calls();

    // A SECOND exposure of the same word: perro must move New → WordBox.
    send(&app, post("/v2/events", enc("c2", now))).await;
    let (_, after) = send(&app, get("/v2/words/es/report")).await;

    assert!(
        store.streams_since_calls() > fetches,
        "new events must actually be fetched"
    );
    assert_eq!(after["new"].as_array().map(Vec::len), Some(0), "{after}");
    assert_eq!(
        after["wordBox"].as_array().map(Vec::len),
        Some(1),
        "{after}"
    );
}

/// One user's cached response must never be served to another.
#[tokio::test]
async fn the_distribution_cache_is_per_user() {
    let (app, _) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);

    // `dev-user` meets a word; `other-user` has met nothing.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"c4",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;

    let (_, mine) = send(&app, get(&uri)).await;
    assert_eq!(mine["summary"]["tracked"], 1);

    let (_, theirs) = send(&app, get_as(&uri, "other-user")).await;
    assert_eq!(
        theirs["summary"]["tracked"], 0,
        "another user's vocabulary is not mine"
    );
}

// ── SV-40: the gloss decision must survive lemmatization ────────────────────

fn gloss_line(line: &str, words: &[&str]) -> Request<Body> {
    post(
        "/v2/gloss",
        serde_json::json!({ "lang": "es",
             "glossLang": "en",
             "line": line,
             "words": words }),
    )
}

/// The bug this endpoint exists to kill. The extension keyed its known-word set
/// by lowercased SURFACE while the cloud keys proficiency by LEMMA, so every
/// conjugation missed the lookup and stayed labelled forever: `saber` read 100%
/// recall on the words page while `sabía` still carried a gloss on screen.
///
/// Deciding server-side, where the lemmatizer lives, is the whole fix.
#[tokio::test]
async fn a_known_lemma_suppresses_the_gloss_of_its_conjugations() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;

    let (status, body) =
        send(&app, gloss_line("Yo no sabía nada de eso.", &["sabía"])).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(word["word"], "sabía", "the surface is echoed back: {body}");
    assert_eq!(
        word["lemma"], "saber",
        "the surface must resolve to its lemma: {body}"
    );
    assert_eq!(
        word["skip"], "known",
        "a known lemma must suppress its conjugation: {body}"
    );
}

/// A language written without spaces cannot be split by the client: on
/// non-letters, `すみません、パスポートを見せてください。` is two "words",
/// neither a token, both `untokenized`. Omitting `words` lets the analyzer
/// segment, so what comes back is a token the rest of savi can match.
#[tokio::test]
async fn without_words_the_server_segments_the_line() {
    let app = app();
    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({ "lang": "ja", "glossLang": "en",
                "line": "すみません、パスポートを見せてください。" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words: Vec<&str> = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["word"].as_str().unwrap())
        .collect();
    assert!(words.contains(&"パスポート"), "a real token: {body}");
    assert!(!words.contains(&"、"), "punctuation is not a word: {body}");
    assert!(
        words.iter().all(|w| w.chars().count() < 10),
        "no whole clauses: {body}"
    );
    let see = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["word"] == "見せ")
        .unwrap_or_else(|| panic!("見せ is a token: {body}"));
    assert_eq!(see["lemma"], "見せる", "and it lemmatizes: {body}");
}

/// The other half of the same surface-vs-lemma gap. savi-core drops a token
/// whose LEMMA is a function word, so `estuvieron` can never enter review — yet
/// the extension, seeing only surfaces, labelled it forever. It papered over
/// this with a hand-generated SPANISH_AUXILIARY_FORMS list that had to be kept
/// in sync by hand. The server knows the lemma, so it can just say so.
#[tokio::test]
async fn a_conjugation_of_a_function_word_is_never_glossed() {
    let app = app();

    let (status, body) = send(
        &app,
        gloss_line("Estuvieron aquí toda la tarde.", &["estuvieron"]),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(
        word["skip"], "function-word",
        "an auxiliary conjugation is unreviewable: {body}"
    );
}

/// A language savi has no analyzer for must say so PER REQUEST, not hide
/// behind per-word noise. Founder report (2026-08-11): a stale "fr" target
/// language — switched to FR and back in the app, with the old value cached in
/// a running extension — glossed half an episode as all-"untokenized". Seven
/// ordinary Spanish words "untokenized" told nobody anything; "no-analyzer"
/// names the one condition that was actually true.
///
/// The example language moved from `fr` to `ko` in 0.47.0, when SV-33 gave
/// French an analyzer and the original premise stopped being true. Korean is
/// selectable in the app and deliberately un-analyzed, so it is the honest
/// stand-in — and the scenario is unchanged: a cached language that does not
/// match the line, which is exactly the shape of the founder's bug.
#[tokio::test]
async fn an_unsupported_language_reports_no_analyzer_not_untokenized() {
    let app = app();

    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({
                "lang": "ko", "glossLang": "en",
                "line": "No sé qué pasa, Flor.\nSiento que Ramiro se aleja, \
                     cada vez más.",
                "words": ["sé",
                     "pasa",
                     "siento",
                     "aleja",
                     "cada",
                     "vez",
                     "más"],
            }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words = body["words"].as_array().unwrap();
    assert_eq!(words.len(), 7);
    for w in words {
        assert_eq!(
            w["skip"], "no-analyzer",
            "every word carries the request-level verdict: {body}"
        );
    }
}

/// The other half of the no-analyzer verdict: a language savi DOES analyze must
/// never report it.
///
/// This is the assertion that would have caught the rebase gap. When SV-33
/// added French and German, the existing no-analyzer test still used `fr` as
/// its unsupported example — so it failed loudly, but only because something
/// asserted the negative. Nothing asserted the positive, and a cloud built
/// without the `fr`/`de` features would have glossed both languages as
/// all-"no-analyzer" with a fully green suite.
#[tokio::test]
async fn french_and_german_have_analyzers() {
    let app = app();

    for (lang, line, words) in [
        (
            "fr",
            "Je ne sais pas ce qui se passe.",
            vec!["sais", "passe"],
        ),
        (
            "de",
            "Ich habe das Buch im Haus gelesen.",
            vec!["buch", "haus", "gelesen"],
        ),
    ] {
        let (status, body) = send(
            &app,
            post(
                "/v2/gloss",
                serde_json::json!({ "lang": lang,
                     "glossLang": "en",
                     "line": line,
                     "words": words }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{lang} body: {body}");
        for w in body["words"].as_array().unwrap() {
            assert_ne!(w["skip"], "no-analyzer", "{lang} has an analyzer: {w}");
            assert!(w["lemma"].is_string(), "{lang} resolved a lemma: {w}");
        }
    }
}

/// The same line in its own language decides normally — the exact cue from the
/// founder's episode, newline and proper nouns included. Guards the analyzer
/// and the lookup keying against each word the extension actually sent.
#[tokio::test]
async fn the_watched_line_resolves_every_candidate_in_spanish() {
    let app = app();

    let (status, body) = send(
        &app,
        gloss_line(
            "No sé qué pasa, Flor.\nSiento que Ramiro se aleja, cada vez más.",
            &["sé", "pasa", "siento", "aleja", "cada", "vez", "más"],
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    for w in body["words"].as_array().unwrap() {
        assert_ne!(
            w["skip"], "untokenized",
            "every candidate is a token of its own line: {w}"
        );
        assert_ne!(w["skip"], "no-analyzer", "Spanish has an analyzer: {w}");
    }
}

/// An unknown content word is NOT skipped — it is the case that must still get
/// a label. (This test app has no AI provider configured, so no `gloss` text
/// comes back; the decision must be independent of the translation succeeding,
/// or a provider outage would silently mark every word known.)
#[tokio::test]
async fn an_untracked_content_word_is_not_skipped() {
    let app = app();

    let (status, body) =
        send(&app, gloss_line("El pañuelo está sucio.", &["pañuelo"])).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(word["lemma"], "pañuelo", "body: {body}");
    assert!(
        word["skip"].is_null(),
        "an untracked word must stay glossable: {body}"
    );
}

/// **Hearing a word is not knowing it.**
///
/// Founder report: `arreglar`, `iglesia`, `pastor`, `cortar` and `metió` all
/// read as near-100% recall and went unglossed within five minutes of watching
/// — words he does not know. All five lemmatize correctly, so this is not the
/// lemma gap; it is what the gloss decision asks.
///
/// It asks `proficiency`, which is RETRIEVABILITY at `now` — the model's
/// estimate that you could recall the word this second. A passive encounter
/// seeds a card anchored at that instant, so minutes later retrievability is
/// ~0.999 and every threshold in `(0,1)` is cleared. The word is suppressed
/// precisely when the learner most needs it, and re-suppressed on every repeat,
/// which is why a whole episode's new vocabulary can vanish at once.
///
/// The distribution chart hit this exact trap and fixed it by asking for
/// MATURITY (stability ≥ 21 days) instead — durable knowledge rather than a
/// momentary state. Its docs say so in as many words: *"a word met five minutes
/// ago read as known."* The gloss path never got the same treatment.
#[tokio::test]
async fn a_word_heard_minutes_ago_is_still_glossed() {
    let app = app();
    let now = savi_core::event::now_ms();

    // One passive exposure, five minutes ago — the shape of watching an
    // episode.
    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"heard-1",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":"episode:1:line:7",
                    "occurredAtMs": now - 5 * 60_000,
                     "createdAtMs": now - 5 * 60_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let word = &body["words"][0];
    assert_eq!(word["lemma"], "iglesia", "body: {body}");
    assert!(
        word["skip"].is_null(),
        "hearing a word once, five minutes ago, must not mark it known: {body}"
    );
}

/// The same word after ONE exposure a month ago is still not known — the point
/// is durable evidence, not recency in either direction. Without this, "fix"
/// the test above by inverting the rule and a word you genuinely learned years
/// ago starts being glossed forever.
#[tokio::test]
async fn a_word_heard_once_long_ago_is_also_still_glossed() {
    let app = app();
    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"heard-old",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":null,
                    "occurredAtMs": now - 30 * DAY,
                     "createdAtMs": now - 30 * DAY
                }]
            }),
        ),
    )
    .await;

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert!(
        word_skip(&body).is_null(),
        "one exposure is not knowledge, ever: {body}"
    );
}

/// …and the other direction, which is what stops the fix from being "gloss
/// everything": a word the learner explicitly marked known stays suppressed.
#[tokio::test]
async fn an_explicitly_known_word_stays_suppressed() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"iglesia"}),
        ),
    )
    .await;

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "a deliberate mark must still win: {body}"
    );
}

/// The founder's counter to a maturity gate, pinned: a word learned LAST WEEK
/// has stability far under 21 days and is still learned.
///
/// The first fix for "hearing is not knowing" required maturity, and the
/// founder rejected it: "I should know a lot of words that are not mature
/// yet." The replacement gates on the meaning having been PRESENTED — so a
/// word whose gloss was on screen an hour ago, recall still high, suppresses
/// today. Under the maturity gate this test fails, which is exactly why it
/// exists: it blocks that gate from coming back.
#[tokio::test]
async fn a_recently_learned_immature_word_is_still_suppressed() {
    let app = app();
    let now = savi_core::event::now_ms();

    // The meaning was PRESENTED: a glossed encounter, label on screen, an hour
    // ago. Stability is the seed (~0.5 days) — nowhere near mature.
    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"gl-1",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":"episode:1:line:3",
                        "encounterContext":"glossed",
                        "gloss":"church",
                    "occurredAtMs": now - 3_600_000,
                     "createdAtMs": now - 3_600_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "meaning seen an hour ago + recall above threshold must suppress, \
         however immature the card: {body}"
    );
}

/// The reviewer road still suppresses — reviews present the meaning too.
#[tokio::test]
async fn a_word_matured_through_reviews_is_suppressed() {
    let app = app();
    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    let analyzer = AnalyzerRegistry::new().get("es").expect("es analyzer");
    let lemma = analyzer
        .reportable_lemmas("iglesia")
        .into_iter()
        .next()
        .unwrap()
        .lemma;

    // Spaced successful reviews grow stability past the 21-day maturity line —
    // the same ladder `words/distribution` uses to call a word Known.
    for (i, at) in [now - 40 * DAY, now - 20 * DAY, now - 5 * DAY]
        .into_iter()
        .enumerate()
    {
        let (status, body) = send(
            &app,
            post(
                "/v2/events",
                serde_json::json!({
                    "reviews": [{
                        "id": format!("rev-{i}"), "lang": "es", "lemma": lemma,
                        "senseKey": "church", "gloss": "church",
                        "direction": "comprehension", "rating": 4,
                        "occurredAtMs": at, "createdAtMs": at
                    }]
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    }

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "a word earned through spaced review must stay suppressed: {body}"
    );
}

fn word_skip(body: &serde_json::Value) -> &serde_json::Value {
    &body["words"][0]["skip"]
}

/// The review page's headline number: words CLEARED today, not words owed.
///
/// Counted DISTINCT, because relearning re-shows a lapsed word later in the
/// same session — counting rows would tell someone they reviewed 3 words when
/// they cleared 2, inflating the one number that is supposed to be earned.
///
/// And measured from the instant the CLIENT calls midnight: the server does no
/// calendar arithmetic, so a UTC-3 learner's evening session is not filed as
/// tomorrow's work.
#[tokio::test]
async fn the_overview_counts_distinct_words_reviewed_since_the_clients_midnight(
) {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    let rate = |id: &str, lemma: &str, at: i64| {
        serde_json::json!({
            "reviews": [{
                "id": id, "lang": "es", "lemma": lemma, "senseKey": "s",
                "gloss": "g", "direction": "comprehension", "rating": 3,
                "occurredAtMs": at, "createdAtMs": at
            }]
        })
    };
    // Yesterday evening — before the client's midnight, so not today's work.
    send(
        &app,
        post("/v2/events", rate("r-old", "perro", now - 12 * HOUR)),
    )
    .await;
    // Today: two distinct words, one of them graded twice (a lapse re-shown).
    send(
        &app,
        post("/v2/events", rate("r-1", "iglesia", now - 5 * HOUR)),
    )
    .await;
    send(
        &app,
        post("/v2/events", rate("r-2", "iglesia", now - 4 * HOUR)),
    )
    .await;
    let (status, body) = send(
        &app,
        post("/v2/events", rate("r-3", "nube", now - 3 * HOUR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["reviewedSince"], 2,
        "two distinct words today; the re-shown lapse counts once and \
         yesterday \
             is excluded: {body}"
    );

    // No instant, no claim — absent rather than 0, which would read as "you
    // have done nothing today" to a client that simply didn't ask.
    let (_, body) = send(&app, get("/v2/review/es/overview")).await;
    assert!(
        body.get("reviewedSince").is_none(),
        "unasked must not answer zero: {body}"
    );
}

/// A scene is retrieval, and the counter has to say so (SV-10).
///
/// Counting only `review_events` told a learner who had spent an afternoon in
/// situation practice that they had reviewed nothing — wrong, and the wrong
/// thing to tell them. What counts is what they PRODUCED: reading a word an
/// NPC said is exposure, and a scene where the learner said nothing is not a
/// day's work.
#[tokio::test]
async fn the_overview_counts_words_the_learner_produced_in_a_scene() {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    let heard = |lang: &str, text: &str, source: &str, at: i64| {
        serde_json::json!({ "lang": lang,
         "text": text,
         "source": source,
     "occurredAtMs": at })
    };
    // Said out loud by the learner, in one scene.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "quiero facturar", "chat:spoken:s1", now - 2 * HOUR),
        ),
    )
    .await;
    // Copied off the screen — weaker evidence, but still uttered, so it counts.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "maleta", "chat:echo:s1", now - 2 * HOUR),
        ),
    )
    .await;
    // The NPC's line, shown and voiced. Exposure, not retrieval.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "aeropuerto", "chat:read:s1", now - 2 * HOUR),
        ),
    )
    .await;
    let (status, body) = send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "aeropuerto", "chat:heard:s1", now - 2 * HOUR),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["reviewedSince"], 3,
        "quiero + facturar + maleta; the NPC's own word is not the learner's \
             work: {body}"
    );
}

/// A word both drilled and used in a scene is ONE word.
#[tokio::test]
async fn a_word_reviewed_and_then_spoken_is_counted_once() {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "reviews": [{
                    "id": "r-dup",
                         "lang": "es",
                         "lemma": "maleta",
                         "senseKey": "s",
                    "gloss": "g", "direction": "comprehension", "rating": 3,
                    "occurredAtMs": now - 5 * HOUR,
                     "createdAtMs": now - 5 * HOUR
                }]
            }),
        ),
    )
    .await;
    send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "es", "text": "maleta", "source": "chat:spoken:s1",
                "occurredAtMs": now - 2 * HOUR
            }),
        ),
    )
    .await;

    let (_, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(
        body["reviewedSince"], 1,
        "one word, two ways of meeting it: {body}"
    );
}

// ── SV-26: the Level-2 projection cache ────────────────────────────────────

/// Every review-flavoured read used to replay the user's ENTIRE encounter
/// history from scratch. Tolerable at page cadence; fatal for SV-40, which
/// asks a question per subtitle line — ~900 full folds an episode.
///
/// Reads of the same (user, lang) must therefore share one fold.
#[tokio::test]
async fn repeated_reads_share_one_projection() {
    let (app, state) = app_with_state();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    let before = state.deck_cache.builds("leon", "es");

    for _ in 0..5 {
        let (status, _) =
            send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
        assert_eq!(status, StatusCode::OK);
    }

    assert_eq!(
        state.deck_cache.builds("leon", "es") - before,
        1,
        "five reads must fold the history once, not five times"
    );
}

/// The cache is a CACHE: new evidence has to be visible, or a word marked
/// known mid-episode would keep its label until a redeploy. Invalidation keys
/// off rows ACTUALLY stored — ingest is `ON CONFLICT DO NOTHING`, so a replayed
/// batch changes nothing and must not force a re-fold.
#[tokio::test]
async fn ingesting_new_evidence_refolds_but_a_replay_does_not() {
    let (app, state) = app_with_state();
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await; // prime
    let after_prime = state.deck_cache.builds("leon", "es");

    // New evidence → the next read must see it.
    let (status, body) = send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let (_, body) =
        send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    assert_eq!(
        body["words"][0]["skip"], "known",
        "a fresh mark-known must apply: {body}"
    );
    let after_evidence = state.deck_cache.builds("leon", "es");
    assert!(after_evidence > after_prime, "new evidence must invalidate");

    // A replayed batch stores nothing — no re-fold.
    let replay = serde_json::json!({
        "encounters": [{"id":"e1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": []
    });
    // first time: stores 1
    send(&app, post("/v2/events", replay.clone())).await;
    let after_first = state.deck_cache.builds("leon", "es");
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    let baseline = state.deck_cache.builds("leon", "es");

    send(&app, post("/v2/events", replay)).await; // identical UUID → stores 0
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    assert_eq!(
        state.deck_cache.builds("leon", "es"),
        baseline,
        "a replayed batch stores no rows and must not invalidate \
             (after_first={after_first})"
    );
}

/// The cache must not let one user read another's deck.
#[tokio::test]
async fn the_projection_cache_is_per_user() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;

    let other = Request::builder()
        .method("POST")
        .uri("/v2/gloss")
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({"lang":"es","glossLang":"en","line":"Yo no \
             sabía \
                 nada.","words":["sabía"]})
            .to_string(),
        ))
        .unwrap();
    let (status, body) = send(&app, other).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(
        body["words"][0]["skip"].is_null(),
        "leon's marked-known word must not leak into khalifa's decisions: \
             {body}"
    );
}

/// The delta fold: after the first fold, a new batch must be folded ONTO the
/// existing deck, not trigger another whole-history replay. This is the ~90x
/// that separates "fewer folds" from "cheap folds".
#[tokio::test]
async fn new_events_fold_onto_the_existing_deck_instead_of_replaying() {
    let (app, state) = app_with_state();
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await; // cold fold
    let full_after_prime = state.deck_cache.full_folds("leon", "es");

    for i in 0..3 {
        let at = T0 + 10_000 + i * 1000;
        let batch = serde_json::json!({
            "encounters": [{"id":format!("d{i}"),
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": at,
                "createdAtMs": at}],
            "actions": []
        });
        let (status, body) = send(&app, post("/v2/events", batch)).await;
        assert_eq!(status, StatusCode::OK, "body: {body}");
        send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    }

    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        full_after_prime,
        "in-order batches must take the delta path, never a whole-history \
             replay"
    );
    assert!(
        state.deck_cache.builds("leon", "es") > 1,
        "the deck must actually have been refreshed for each batch"
    );
}

/// A BACKDATED event breaks the delta path's precondition — FSRS is
/// path-dependent, so it has to be replayed in its true position. The cache
/// must notice and rebuild, and the answer must match a fold that never
/// cached at all.
///
/// Real sources: an Anki seed import writes historical events, and a device
/// that was offline pushes a batch older than what already synced.
#[tokio::test]
async fn a_backdated_event_forces_a_rebuild_and_matches_an_uncached_fold() {
    let (app, state) = app_with_state();

    let recent = serde_json::json!({
        "encounters": [{"id":"r1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 900_000,
            "createdAtMs": T0 + 900_000}],
        "actions": []
    });
    send(&app, post("/v2/events", recent.clone())).await;
    // fold, watermark set
    send(&app, gloss_line("Una nube gris.", &["nube"])).await;
    let full_before = state.deck_cache.full_folds("leon", "es");

    // Now a batch stamped EARLIER than what is already folded.
    let backdated = serde_json::json!({
        "encounters": [{"id":"b1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 950_000}],
        "actions": []
    });
    send(&app, post("/v2/events", backdated.clone())).await;
    let (_, cached) = send(&app, gloss_line("Una nube gris.", &["nube"])).await;

    assert!(
        state.deck_cache.full_folds("leon", "es") > full_before,
        "a backdated arrival must force a whole-history replay"
    );

    // Same events, never cached: the two must agree exactly.
    let fresh_app = app_with_state().0;
    send(&fresh_app, post("/v2/events", recent)).await;
    send(&fresh_app, post("/v2/events", backdated)).await;
    let (_, uncached) =
        send(&fresh_app, gloss_line("Una nube gris.", &["nube"])).await;

    // Compared with a tolerance, not exactly: proficiency is retrievability at
    // the REQUEST's `now`, and these two requests are milliseconds apart, so
    // the last few float digits legitimately differ. A real fold divergence
    // (a dropped or double-counted event) moves this far more than 1e-9.
    let (a, b) = (
        cached["words"][0]["proficiency"].as_f64().unwrap(),
        uncached["words"][0]["proficiency"].as_f64().unwrap(),
    );
    assert!(
        (a - b).abs() < 1e-9,
        "a rebuilt deck must equal one folded from scratch\ncached:   \
             {cached}\nuncached: {uncached}"
    );
}

/// Cold start (SV-26): a fresh process — Cloud Run start, deploy, scale-to-zero
/// — has empty memory. Restoring the persisted fold must give the SAME answers
/// as the warm instance, without replaying the log.
#[tokio::test]
async fn a_cold_start_restores_the_fold_instead_of_replaying_the_log() {
    let store =
        std::sync::Arc::new(savi_cloud::store::InMemoryStore::default());
    let warm = app_sharing(store.clone());

    send(
        &warm.0,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    let batch = serde_json::json!({
        "encounters": [{"id":"c1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": []
    });
    send(&warm.0, post("/v2/events", batch)).await;
    let (_, warm_body) =
        send(&warm.0, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    // Persisting is deliberately OFF the request path (awaiting it made every
    // cold read wait for the whole write), so it is eventually consistent —
    // wait for it to land rather than racing it.
    let mut persisted = false;
    for _ in 0..200 {
        if savi_cloud::store::Store::lemma_state_load(
            store.as_ref(),
            "leon",
            "es",
            savi_cloud::lemma_state::PROJECTION_VERSION,
        )
        .await
        .unwrap()
        .is_some()
        {
            persisted = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(persisted, "the background persist never landed");

    // A NEW instance over the SAME store: empty memory, persisted rows present.
    let cold = app_sharing(store);
    let (status, cold_body) =
        send(&cold.0, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    assert_eq!(status, StatusCode::OK, "body: {cold_body}");
    assert_eq!(
        cold_body["words"][0]["skip"], warm_body["words"][0]["skip"],
        "a restored fold must decide identically\nwarm: {warm_body}\ncold: \
             {cold_body}"
    );
    assert_eq!(
        cold.1.deck_cache.full_folds("leon", "es"),
        0,
        "the cold instance must RESTORE, not replay the history"
    );
}

/// The persisted cursor for `(leon, es)`, once the background persist lands —
/// polled, because persisting is deliberately off the request path.
async fn wait_for_persisted_cursor(
    store: &InMemoryStore,
    changed_from: Option<i64>,
) -> savi_cloud::store::PersistedProjection {
    for _ in 0..200 {
        if let Some(saved) = savi_cloud::store::Store::lemma_state_load(
            store,
            "leon",
            "es",
            savi_cloud::lemma_state::PROJECTION_VERSION,
        )
        .await
        .unwrap()
        {
            if changed_from != Some(saved.folded_rows) {
                return saved;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("the background persist never landed");
}

/// SV-49: a delta CAN persist — the durable cursor must not be able to fall
/// permanently behind. `persist` used to run only on full folds, and a
/// successful restore + delta is exactly what keeps a full fold from ever
/// running again: one production cursor sat at 500 folded rows while the log
/// grew past 40,000, so every cold start re-fetched the whole backlog (~8 MB)
/// as a "delta", forever. A delta at or over `PERSIST_DELTA_ROWS` now
/// re-persists, capping what the next cold start can be asked to re-fetch.
#[tokio::test]
async fn a_large_delta_advances_the_persisted_cursor() {
    let store = Arc::new(InMemoryStore::default());
    let (app, state) = app_sharing(store.clone());

    // A first fold persists the baseline cursor (the full-fold path).
    let seed = serde_json::json!({
        "encounters": [{"id":"seed",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1_000,
            "createdAtMs": T0 + 1_000}],
        "actions": []
    });
    send(&app, post("/v2/events", seed)).await;
    send(&app, get("/v2/words/es/report")).await;
    let baseline = wait_for_persisted_cursor(&store, None).await;
    assert_eq!(baseline.folded_rows, 1);

    // A capture backlog the size of the threshold lands…
    let n = savi_cloud::routes::PERSIST_DELTA_ROWS;
    let encounters: Vec<serde_json::Value> = (0..n)
        .map(|i| {
            serde_json::json!({
                "id": format!("d{i}"), "lang": "es", "surface": "nube",
                "reading": null, "pos": null, "source": null,
                "occurredAtMs": T0 + 2_000 + i, "createdAtMs": T0 + 2_000 + i
            })
        })
        .collect();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({"encounters": encounters, "actions": []}),
        ),
    )
    .await;

    // …the next read folds it as a DELTA, not a replay…
    let folds_before = state.deck_cache.full_folds("leon", "es");
    send(&app, get("/v2/words/es/report")).await;
    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        folds_before,
        "an in-order, complete batch must take the delta path"
    );

    // …and the durable cursor still advances to cover it.
    let saved =
        wait_for_persisted_cursor(&store, Some(baseline.folded_rows)).await;
    assert_eq!(
        saved.folded_rows,
        1 + n,
        "the persisted cursor must cover the whole backlog"
    );
}

/// The flip side of [`a_large_delta_advances_the_persisted_cursor`]: during
/// watching a drain lands every ~30 s, and re-persisting tens of thousands of
/// `lemma_state` rows to move the cursor a handful of events is the churn the
/// full-fold-only rule was protecting against. Small deltas still skip it.
#[tokio::test]
async fn a_small_delta_leaves_the_persisted_cursor_alone() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());

    let seed = serde_json::json!({
        "encounters": [{"id":"seed",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1_000,
            "createdAtMs": T0 + 1_000}],
        "actions": []
    });
    send(&app, post("/v2/events", seed)).await;
    send(&app, get("/v2/words/es/report")).await;
    let baseline = wait_for_persisted_cursor(&store, None).await;

    // One more encounter — a watching drain, not a backlog.
    let drip = serde_json::json!({
        "encounters": [{"id":"drip",
            "lang":"es",
            "surface":"gris",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 2_000,
            "createdAtMs": T0 + 2_000}],
        "actions": []
    });
    send(&app, post("/v2/events", drip)).await;
    send(&app, get("/v2/words/es/report")).await;

    // Persisting is a background spawn; on the in-memory store it lands in
    // microseconds when it happens at all, so a generous pause makes its
    // absence observable rather than merely unobserved.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let saved = savi_cloud::store::Store::lemma_state_load(
        store.as_ref(),
        "leon",
        "es",
        savi_cloud::lemma_state::PROJECTION_VERSION,
    )
    .await
    .unwrap()
    .expect("the baseline persist is still there");
    assert_eq!(
        saved.folded_rows, baseline.folded_rows,
        "a one-event delta must not rewrite the persisted projection"
    );
}

/// `projection_version` is what stops a stored fold silently outliving a change
/// to the rules it was folded under (the analyzer, FSRS weights, stopwords).
#[tokio::test]
async fn a_stale_projection_version_is_ignored_rather_than_served() {
    let store = savi_cloud::store::InMemoryStore::default();
    let saved = savi_cloud::store::PersistedProjection {
        rows: Vec::new(),
        folded_through_seq: 42,
        folded_rows: 7,
        max_occurred_at_ms: T0,
    };
    let current = savi_cloud::lemma_state::PROJECTION_VERSION;
    savi_cloud::store::Store::lemma_state_save(
        &store,
        "leon",
        "es",
        &saved,
        current - 1,
    )
    .await
    .unwrap();

    let loaded = savi_cloud::store::Store::lemma_state_load(
        &store, "leon", "es", current,
    )
    .await
    .unwrap();

    assert!(
        loaded.is_none(),
        "a fold stamped with an older rule set must not be served"
    );
}

/// SV-26: the word screens must SHARE the fold. Each of these used to replay
/// the user's entire history independently — opening Review then Stats folded
/// the log four or five times.
#[tokio::test]
async fn the_word_endpoints_share_one_fold() {
    let (app, state) = app_with_state();
    let batch = serde_json::json!({
        "encounters": [
            {"id":"s1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 1000,
                "createdAtMs": T0 + 1000},
            {"id":"s2",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 2000,
                "createdAtMs": T0 + 2000}
        ],
        "actions": []
    });
    send(&app, post("/v2/events", batch)).await;

    // Prime once, then hit every migrated endpoint.
    send(&app, get("/v2/words/es/report")).await;
    let baseline = state.deck_cache.full_folds("leon", "es");

    for uri in [
        "/v2/words/es/report",
        "/v2/words/es/buckets",
        "/v2/words/es/list",
        "/v2/words/es/proficiency",
    ] {
        let (status, body) = send(&app, get(uri)).await;
        assert_eq!(status, StatusCode::OK, "{uri} → {body}");
    }
    send(&app, gloss_line("Una nube gris.", &["nube"])).await;

    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        baseline,
        "every word screen must read the shared fold, not replay the history"
    );
}

/// The migration must not CHANGE any answer — `report_from_aggs` and
/// `buckets_from_aggs` are extractions, and `report_over`/`buckets_over` now
/// delegate to them, so the two paths have to agree exactly.
#[tokio::test]
async fn the_cached_projections_match_the_uncached_ones() {
    let (app, _) = app_with_state();
    let batch = serde_json::json!({
        "encounters": [
            {"id":"m1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 1000,
                "createdAtMs": T0 + 1000},
            {"id":"m2",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 2000,
                "createdAtMs": T0 + 2000},
            {"id":"m3",
                "lang":"es",
                "surface":"pañuelo",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 3000,
                "createdAtMs": T0 + 3000}
        ],
        "actions": [{"id":"m4",
            "kind":"flagged",
            "lang":"es",
            "lemma":"llevar",
            "pos":null,
            "source":null,
            "intervalDays":null,
            "occurredAtMs": T0 + 4000,
            "createdAtMs": T0 + 4000}]
    });
    send(&app, post("/v2/events", batch.clone())).await;
    let (_, cached_report) = send(&app, get("/v2/words/es/report")).await;
    let (_, cached_buckets) = send(&app, get("/v2/words/es/buckets")).await;

    // A second instance that has never folded: same store contents, cold cache.
    let fresh = app_with_state().0;
    send(&fresh, post("/v2/events", batch)).await;
    let (_, fresh_report) = send(&fresh, get("/v2/words/es/report")).await;
    let (_, fresh_buckets) = send(&fresh, get("/v2/words/es/buckets")).await;

    assert_eq!(
        cached_report, fresh_report,
        "report must be unchanged by the cache"
    );
    assert_eq!(
        cached_buckets, fresh_buckets,
        "buckets must be unchanged by the cache"
    );
}

/// A client that gives up mid-fold must not take the fold down with it.
///
/// The extension aborts a gloss fetch at 8s (`FETCH_TIMEOUT_MS`). The fold used
/// to run inline in the request future, so that abort dropped the handler
/// before `deck_cache.put` ever ran — and the next subtitle line restarted the
/// same ~20s fold and died the same way, so a cold cache could never be warmed.
/// Measured on the founder's machine: 21.88s cold, 1.86s warm, and 110s of
/// unbroken failures with no recovery.
#[tokio::test]
async fn an_abandoned_request_still_publishes_its_fold() {
    let store = Arc::new(InMemoryStore::default());
    let (app, state) = app_sharing(store.clone());
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-1",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "precondition: nothing folded yet, or this test proves nothing"
    );

    // Make the fold slow enough that we can cut the client off DURING it.
    store.set_stream_delay(std::time::Duration::from_millis(300));

    let racing = app.clone();
    let handle = tokio::spawn(async move {
        racing.oneshot(get("/v2/words/es/report")).await
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    handle.abort(); // the client hung up

    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "the abort must land mid-fold — if the fold already finished this \
             proves nothing"
    );

    let mut warmed = false;
    for _ in 0..200 {
        if state.deck_cache.get_stale("leon", "es").is_some() {
            warmed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(
        warmed,
        "an abandoned request must still leave a published fold behind"
    );
}

/// A panic inside the detached fold must reach the caller as a 500 rather than
/// hanging the request forever. `JoinError` is the only new failure mode the
/// spawn introduces — inline, a panic unwound through the handler; detached, it
/// lands in the JoinHandle and has to be translated back.
#[tokio::test]
async fn a_panicking_fold_surfaces_as_an_error_instead_of_hanging() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _state) = app_sharing(store.clone());
    store.set_panic_on_streams(true);

    let (status, _body) = send(&app, get("/v2/words/es/report")).await;

    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "a panicking fold must answer 500, not hang or resolve to a bogus \
             projection"
    );
}

/// The warm endpoint exists so the FIRST subtitle line doesn't pay for the
/// fold. `cached` is what makes "did the cold start actually get fixed?"
/// answerable by looking rather than guessing.
#[tokio::test]
async fn warm_folds_once_and_reports_whether_it_was_already_warm() {
    let (app, _state) = app_with_state();
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-2",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, cold) =
        send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {cold}");
    assert_eq!(cold["ok"], true);
    assert_eq!(
        cold["cached"], false,
        "a cold slot must report cached=false: {cold}"
    );
    assert!(
        cold["lemmas"].as_i64().unwrap() >= 1,
        "it folded something: {cold}"
    );
    assert!(cold["foldedAtMs"].as_i64().unwrap() > 0, "stamped: {cold}");

    let (status, warm) =
        send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {warm}");
    assert_eq!(
        warm["cached"], true,
        "the second call must find it warm: {warm}"
    );
}

/// A transport that records how many translate calls are in flight at once.
struct ConcurrencyProbe {
    in_flight: std::sync::atomic::AtomicUsize,
    max_in_flight: std::sync::atomic::AtomicUsize,
    calls: std::sync::atomic::AtomicUsize,
}

impl savi_cloud::ai::LlmTransport for ConcurrencyProbe {
    fn chat(
        &self,
        _p: &savi_cloud::ai::ChatProvider,
        _m: &[savi_cloud::ai::ChatMessage],
        _t: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        Err(savi_cloud::ai::LlmError::Status(500, "probe".into()))
    }

    fn translate(
        &self,
        _key: &str,
        _url: &str,
        text: &str,
        _target: &str,
        _source: Option<&str>,
        _context: Option<&str>,
        _timeout: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        use std::sync::atomic::Ordering;
        self.calls.fetch_add(1, Ordering::SeqCst);
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.max_in_flight.fetch_max(now, Ordering::SeqCst);
        // Long enough that serial execution could not overlap by accident.
        std::thread::sleep(std::time::Duration::from_millis(120));
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        Ok(savi_cloud::ai::DeeplResult {
            text: format!("<{text}>"),
            detected_source_lang: None,
        })
    }
}

/// A line's words are translated CONCURRENTLY.
///
/// The provider call blocks (`ureq`, with retries) and these used to run one
/// after another. That was survivable only because a practised learner skips
/// most words — with a full history, two or three survive the known-check.
///
/// A NEW language inverts it: nothing is known, so nothing is skipped and every
/// content word is pending. Ten-plus serial round trips per subtitle line
/// reliably passed the extension's 8s per-line budget, which aborts the fetch —
/// so French glossing appeared as an unbroken run of cancelled requests
/// (founder report, SV-33 dogfooding). Serialisation was the only cause; the
/// words are independent.
#[tokio::test]
async fn a_lines_words_are_translated_concurrently() {
    use std::sync::atomic::Ordering;

    let probe = Arc::new(ConcurrencyProbe {
        in_flight: Default::default(),
        max_in_flight: Default::default(),
        calls: Default::default(),
    });
    let app = app_with_ai(probe.clone());

    // Eight unknown French words: a fresh learner's line, where nothing is
    // skipped because nothing has ever been encountered.
    let words = vec![
        "sais", "passe", "aujourd", "ville", "maison", "livre", "route",
        "matin",
    ];
    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({
                "lang": "fr", "glossLang": "en",
                "line": "Je ne sais pas ce qui se passe aujourd hui en ville \
                     maison livre route matin.",
                "words": words,
            }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(
        probe.calls.load(Ordering::SeqCst) > 1,
        "several words needed translating: {body}"
    );
    assert!(
        probe.max_in_flight.load(Ordering::SeqCst) > 1,
        "translations must overlap; saw a peak of {} in flight, i.e. serial",
        probe.max_in_flight.load(Ordering::SeqCst)
    );
    // …but bounded, so a long line cannot open a connection per word.
    assert!(
        probe.max_in_flight.load(Ordering::SeqCst) <= 6,
        "concurrency stays within the cap, saw {}",
        probe.max_in_flight.load(Ordering::SeqCst)
    );
}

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

#[tokio::test]
async fn japanese_baseline_refreshes_other_instances_and_legacy_comprehension() {
    let store = Arc::new(InMemoryStore::default());
    let (writer, _) = app_sharing(store.clone());
    let (reader, state) = app_sharing(store);
    let old = savi_core::event::now_ms() - 100 * 86_400_000;
    let (_, _) = send(&writer, post("/v2/events", serde_json::json!({"reviews":[{
        "id":"eat-reviewed","lang":"ja","lemma":"食べる","senseKey":"eat","gloss":"eat",
        "direction":"comprehension","rating":3,"occurredAtMs":old,"createdAtMs":old
    }]}))).await;
    let (_, before) = send(&reader, get("/v2/review/ja/session?size=10")).await;
    assert_eq!(before["cards"].as_array().unwrap().len(), 1, "{before}");
    let folded = state.deck_cache.builds("leon", "ja");
    let mut baseline = post("/v2/watch-review/baseline", serde_json::json!({"records":[{
        "id":"baseline-eat","forms":["食べる","食べない"],"meaning":"eat","source":"confirmed","points":[]
    }]}));
    *baseline.method_mut() = axum::http::Method::PUT;
    let (status, _) = send(&writer, baseline).await;
    assert_eq!(status, StatusCode::OK);
    let (_, after) = send(&reader, get("/v2/review/ja/session?size=10")).await;
    assert!(after["cards"].as_array().unwrap().is_empty(), "{after}");
    let (_, buckets) = send(&reader, get("/v2/words/ja/buckets")).await;
    assert_eq!(buckets["buckets"]["食べる"], "known");
    let (_, gloss) = send(&reader, post("/v2/gloss", serde_json::json!({
        "lang":"ja","glossLang":"en","line":"食べない","words":["食べない"]
    }))).await;
    assert_eq!(gloss["words"][0]["skip"], "known", "{gloss}");
    assert_eq!(state.deck_cache.builds("leon", "ja"), folded, "knowledge changes do not refold event history");
}

#[tokio::test]
async fn worker_health_distinguishes_http_liveness_from_stalled_background_work() {
    let (app, state) = app_with_state();
    let (status, body) = send(&app, get("/v2/review-worker/health")).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["status"], "unavailable");
    let now = savi_core::event::now_ms();
    state.store.review_worker_heartbeat(now - 600_000).await.unwrap();
    let (status, body) = send(&app, get("/v2/review-worker/health")).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["status"], "stalled");
    state.store.review_worker_heartbeat(now).await.unwrap();
    state.store.review_worker_heartbeat(now - 600_000).await.unwrap();
    let (status, body) = send(&app, get("/v2/review-worker/health")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!({"status":"healthy"}));
}
