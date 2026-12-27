use axum::{body::Body, http::Request};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use std::sync::Arc;
use tower::ServiceExt;
fn app() -> axum::Router {
    app_with(Arc::new(InMemoryStore::default()), None)
}
fn app_with(
    store: Arc<InMemoryStore>,
    ai: Option<Arc<savi_cloud::ai::AiState>>,
) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: Default::default(),
        auth: Auth::Dev,
        drive: None,
        ai,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }))
}
async fn request(
    app: axum::Router,
    path: &str,
    body: serde_json::Value,
) -> (u16, serde_json::Value) {
    request_as(app, path, "learner-a", body.to_string()).await
}

async fn request_as(
    app: axum::Router,
    path: &str,
    learner: &str,
    body: String,
) -> (u16, serde_json::Value) {
    let r = app
        .oneshot(
            Request::builder()
                .uri(path)
                .method("POST")
                .header("authorization", format!("Bearer dev:{learner}"))
                .header("content-type", "application/json")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = r.status().as_u16();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}
#[tokio::test]
async fn tokenizer_preserves_whitespace_and_punctuation() {
    let text = "秩序を\n 守る。";
    let (status, body) = request(
        app(),
        "/v2/tokenize",
        serde_json::json!({"lang":"ja","text":text}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        body["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        text
    );
}
#[tokio::test]
async fn gzip_negotiation_reduces_large_transcript_responses() {
    let router = app();
    let body = serde_json::json!({"episodeId":"ep",
        "lang":"ja",
        "lines":(0..80).map(|index|serde_json::json!({"index":index,
    "text":"食べました。秩序を守る。"})).collect::<Vec<_>>()})
    .to_string();
    let send = |encoding: &str| {
        Request::builder()
            .method("POST")
            .uri("/v2/study/episode")
            .header("authorization", "Bearer dev:learner-a")
            .header("content-type", "application/json")
            .header("accept-encoding", encoding)
            .body(Body::from(body.clone()))
            .unwrap()
    };
    let plain = router.clone().oneshot(send("identity")).await.unwrap();
    assert_eq!(plain.status(), 200);
    assert!(plain.headers().get("content-encoding").is_none());
    let plain = plain.into_body().collect().await.unwrap().to_bytes();
    let compressed = router.oneshot(send("gzip")).await.unwrap();
    assert_eq!(compressed.status(), 200);
    assert_eq!(compressed.headers()["content-encoding"], "gzip");
    let compressed = compressed.into_body().collect().await.unwrap().to_bytes();
    assert!(compressed.len() < plain.len() / 2);
    let mut decoded = Vec::new();
    std::io::Read::read_to_end(
        &mut flate2::read::GzDecoder::new(compressed.as_ref()),
        &mut decoded,
    )
    .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&decoded).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&plain).unwrap()
    );
}

#[tokio::test]
async fn episode_analysis_restores_annotations_and_synthesis_without_exposure()
{
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let router = app_with(store.clone(), None);
    let body = serde_json::json!({
        "episodeId":"synced-ep",
        "lang":"ja",
        "lines":[{"index":7,"text":"秩序を 守る。"},{"index":12,"text":"秩序。"}]
    });
    let (status, analysis) =
        request(router.clone(), "/v2/study/episode", body.clone()).await;
    assert_eq!(status, 200, "{analysis}");
    assert_eq!(analysis["annotated"]["lines"][0]["index"], 7);
    let tokens = analysis["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap();
    assert_eq!(
        tokens
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        "秩序を 守る。"
    );
    assert!(tokens.iter().any(|t| t["reading"] == "ちつじょ"));
    assert_eq!(analysis["synthesis"]["knownTokens"], 0);
    let words = analysis["synthesis"]["new"].as_array().unwrap();
    let word = words.iter().find(|w| w["lemma"] == "秩序").unwrap();
    assert_eq!(word["occurrences"], 2);
    assert_eq!(word["lineIndexes"], serde_json::json!([7, 12]));
    let streams = store.streams("learner-a", "ja").await.unwrap();
    assert!(streams.0.is_empty());
    assert!(streams.1.is_empty());
    assert_eq!(
        request(
            router.clone(),
            "/v2/words/mark-known",
            serde_json::json!({"lang":"ja","lemma":"秩序"})
        )
        .await
        .0,
        200
    );
    let (_, known) =
        request(router.clone(), "/v2/study/episode", body.clone()).await;
    assert_eq!(known["synthesis"]["knownTokens"], 2);
    assert!(known["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["lemma"] == "秩序" && t["bucket"] == "known"));
    assert!(!known["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l == "秩序"));
    let (status, other) = request_as(
        router.clone(),
        "/v2/study/episode",
        "learner-b",
        body.to_string(),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(other["synthesis"]["knownTokens"], 0);
    assert!(other["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l == "秩序"));
    let mut regional = body.clone();
    regional["lang"] = "ja-JP".into();
    let (status, regional) =
        request(router.clone(), "/v2/study/episode", regional).await;
    assert_eq!(status, 200, "{regional}");
    assert_eq!(
        regional, known,
        "regional tags must use the same knowledge projection"
    );
    let count = store.streams("learner-a", "ja").await.unwrap();
    assert!(count.0.is_empty());
    assert_eq!(count.1.len(), 1);
    assert!(store.streams("learner-b", "ja").await.unwrap().1.is_empty());
    let (status, _) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":1,"text":"x"},{"index":1,"text":"y"}]}),
    )
    .await;
    assert_eq!(status, 400);
    let r = router
        .oneshot(
            Request::builder()
                .uri("/v2/study/episode")
                .method("POST")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
}

#[tokio::test]
async fn episode_study_keeps_annotation_order_and_sorts_synthesis_indexes() {
    let a = app();
    let path = "/v2/study/episode";
    let body = |lang: &str| {
        serde_json::json!({
            "episodeId": "synthetic",
            "lang": lang,
            "lines": [
                {"index": 12, "text": "秩序。秩序。"},
                {"index": 7, "text": "秩序。"}
            ]
        })
    };
    let (status, result) = request(a.clone(), path, body("ja")).await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["annotated"]["lines"][0]["index"], 12);
    assert_eq!(result["annotated"]["lines"][1]["index"], 7);
    let word = result["synthesis"]["new"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["lemma"] == "秩序")
        .unwrap();
    assert_eq!(word["occurrences"], 3);
    assert_eq!(word["lineIndexes"], serde_json::json!([7, 12]));

    let mut spanish = body("es");
    spanish["lines"] = serde_json::json!([{"index": 4, "text": "La casa."}]);
    let (status, base) = request(a.clone(), path, spanish.clone()).await;
    assert_eq!(status, 200);
    spanish["lang"] = "es-MX".into();
    assert_eq!(request(a.clone(), path, spanish).await, (200, base));
    assert_eq!(request(a, path, body("xx-YY")).await.0, 400);
}

#[tokio::test]
async fn japanese_lookup_preserves_metadata_and_compound_parts() {
    let router = app();
    let r = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/dict/ja/%E6%97%A5%E6%9C%AC")
                .header("authorization", "Bearer dev:learner-a")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    let word: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(word["term"], "日本");
    assert_eq!(word["metadata"]["kanjiLevels"].as_array().unwrap().len(), 2);
    assert_eq!(word["kanji"].as_array().unwrap().len(), 2);
    for k in word["kanji"].as_array().unwrap() {
        assert!(k.get("story").is_none());
        assert!(k.get("communityStory").is_some());
    }
    let body = serde_json::json!({
        "episodeId":"parts", "lang":"ja",
        "lines":[{"index":3,"text":"理事長選"}]
    });
    let (status, result) = request(router, "/v2/study/episode", body).await;
    assert_eq!(status, 200);
    let first = &result["annotated"]["lines"][0]["tokens"][0];
    assert_eq!(first["text"], "理事長", "{result}");
    assert_eq!(first["parts"][0]["text"], "理事");
    assert_eq!(first["parts"][1]["text"], "長");
}

#[tokio::test]
async fn escaped_transcripts_obey_both_wire_and_decoded_limits() {
    let router = app();
    let path = "/v2/study/episode";
    let line = " ".repeat(16000);
    let make = |count: u32| {
        let lines = (0..count)
            .map(|i| serde_json::json!({"index":i,"text":line}))
            .collect::<Vec<_>>();
        serde_json::json!({
            "episodeId":"escaped","lang":"es","lines":lines
        })
        .to_string()
        .replace(' ', r"\u0020")
    };
    let raw = make(23);
    assert!(raw.len() > 2 * 1024 * 1024);
    let (status, reply) =
        request_as(router.clone(), path, "learner-a", raw).await;
    assert_eq!(status, 200);
    assert_eq!(reply["annotated"]["lines"].as_array().unwrap().len(), 23);
    for (count, expected) in [(32, 400), (45, 413)] {
        let (status, _) =
            request_as(router.clone(), path, "learner-a", make(count)).await;
        assert_eq!(status, expected);
    }
}

#[tokio::test]
async fn coverage_is_bounded_account_scoped_and_omits_unchanged_labels() {
    let router = app();
    let body = serde_json::json!({
        "lang":"ja",
        "terms":[{"lemma":"食べる","surface":"食べない","reportable":true}]
    });
    let (status, first) =
        request(router.clone(), "/v2/study/coverage", body.clone()).await;
    assert_eq!(status, 200);
    assert!(first["revision"].as_str().is_some());
    assert_eq!(first["labels"].as_array().unwrap().len(), 1);
    let mut conditional = body.clone();
    conditional["previous"] = first["revision"].clone();
    let (_, unchanged) =
        request(router.clone(), "/v2/study/coverage", conditional.clone())
            .await;
    assert!(unchanged.get("labels").is_none());
    assert!(unchanged.to_string().len() < 200);
    let (status, _) = request(
        router.clone(),
        "/v2/words/mark-known",
        serde_json::json!({"lang":"ja","lemma":"食べる"}),
    )
    .await;
    assert_eq!(status, 200);
    let (_, changed) =
        request(router.clone(), "/v2/study/coverage", conditional).await;
    assert_ne!(changed["revision"], first["revision"]);
    assert_eq!(changed["labels"][0]["bucket"], "known");
    let other = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/study/coverage")
                .header("authorization", "Bearer dev:learner-b")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let other: serde_json::Value = serde_json::from_slice(
        &other.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert!(other["labels"][0]["bucket"].is_null());
    let bad = serde_json::json!({
        "lang":"ja",
        "terms":[{"lemma":"x".repeat(1001),"surface":"x","reportable":true}]
    });
    assert_eq!(
        request(router.clone(), "/v2/study/coverage", bad).await.0,
        400
    );
    assert_eq!(
        request(
            router,
            "/v2/study/coverage",
            serde_json::json!({"lang":"xx","terms":[]})
        )
        .await
        .0,
        400
    );
}

#[tokio::test]
async fn coverage_reuses_terms_and_requests_them_again_after_instance_eviction()
{
    let router = app();
    let body = serde_json::json!({
        "lang":"ja",
        "terms":[{"lemma":"食べる","surface":"食べない","reportable":true}]
    });
    let (_, first) = request(router.clone(), "/v2/study/coverage", body).await;
    assert!(first["termsKey"].as_str().is_some());
    assert_eq!(first["labels"][0]["status"], "no_evidence");
    let compact = serde_json::json!({
        "lang":"ja",
        "termsKey":first["termsKey"],
        "previous":first["revision"]
    });
    let (status, cached) =
        request(router.clone(), "/v2/study/coverage", compact.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(cached["revision"], first["revision"]);
    assert!(cached.get("labels").is_none());
    let (status, miss) =
        request(app(), "/v2/study/coverage", compact.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(miss["termsRequired"], true);
    let other = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/study/coverage")
                .header("authorization", "Bearer dev:learner-b")
                .header("content-type", "application/json")
                .body(Body::from(compact.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let other: serde_json::Value = serde_json::from_slice(
        &other.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(other["termsRequired"], true);
}

#[tokio::test]
async fn coverage_refreshes_baseline_and_anki_evidence_without_encounters() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let router = app_with(store.clone(), None);
    let terms = serde_json::json!({"lang":"ja",
        "terms":[{"lemma":"食べる","surface":"食べない","reportable":true},
    {"lemma":"ます","surface":"ました","reportable":false}]});
    let (_, first) =
        request(router.clone(), "/v2/study/coverage", terms.clone()).await;
    assert_eq!(first["labels"][0]["status"], "no_evidence");
    assert!(first["labels"][1]["status"].is_null());
    let r = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v2/settings/saviRecordedHistoryComplete")
                .header("authorization", "Bearer dev:learner-a")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "value":true,
                        "updatedAtMs":savi_core::event::now_ms()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let compact = serde_json::json!({
        "lang":"ja",
        "termsKey":first["termsKey"],
        "previous":first["revision"]
    });
    let (_, baseline) =
        request(router.clone(), "/v2/study/coverage", compact.clone()).await;
    assert_eq!(baseline["labels"][0]["status"], "new_to_baseline");
    let payload = serde_json::json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"食べる",
        "method":"anki",
        "reviewed":true,
        "suspended":false,
    "intervalDays":30}]});
    let r = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v2/watch-review/knowledge")
                .header("authorization", "Bearer dev:learner-a")
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = r.status().as_u16();
    let result: serde_json::Value = serde_json::from_slice(
        &r.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(status, 200, "{result}");
    let (_, known) = request(router, "/v2/study/coverage", compact).await;
    assert_eq!(known["labels"][0]["status"], "known");
    assert!(store.streams("learner-a", "ja").await.unwrap().0.is_empty());
}

#[tokio::test]
async fn initial_annotation_and_overlay_use_the_same_status_rules() {
    let router = app();
    let (status, _) = request(
        router.clone(),
        "/v2/words/mark-known",
        serde_json::json!({"lang":"ja","lemma":"食べる"}),
    )
    .await;
    assert_eq!(status, 200);
    let (_, a) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":0,"text":"食べました。"}]}),
    )
    .await;
    let tokens = a["annotated"]["lines"][0]["tokens"].as_array().unwrap();
    assert!(tokens.iter().any(|t| t["status"] == "known"));
    assert!(tokens.iter().any(|t| t["reportable"] == false
        && t["status"].is_null()
        && t["bucket"].is_null()));
    let terms: Vec<_> = tokens
        .iter()
        .filter(|t| t["lemma"].is_string())
        .map(|t| {
            serde_json::json!({
                "lemma": t["lemma"],
                "surface": t["text"],
                "reportable": t["reportable"],
            })
        })
        .collect();
    let (_, coverage) = request(
        router,
        "/v2/study/coverage",
        serde_json::json!({"lang":"ja","terms":terms}),
    )
    .await;
    assert_eq!(coverage["labels"].as_array().unwrap().len(), terms.len());
    for (token, label) in tokens
        .iter()
        .filter(|t| t["lemma"].is_string())
        .zip(coverage["labels"].as_array().unwrap())
    {
        assert_eq!(token["status"], label["status"]);
        assert_eq!(token["bucket"], label["bucket"]);
    }
}

#[tokio::test]
async fn malformed_optional_anki_snapshot_does_not_break_word_tools() {
    assert_untrusted_snapshot("invalid").await;
}

#[tokio::test]
async fn wrong_language_snapshot_does_not_imply_a_complete_history() {
    let raw = serde_json::json!({
        "lang": "es", "observedAtMs": savi_core::event::now_ms(),
        "entries": []
    });
    assert_untrusted_snapshot(&raw.to_string()).await;
}

async fn assert_untrusted_snapshot(raw: &str) {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    store
        .watch_context_put("learner-a", "anki:ja", raw)
        .await
        .unwrap();
    store
        .put_setting(
            "learner-a",
            "saviRecordedHistoryComplete",
            serde_json::json!(true),
            1,
        )
        .await
        .unwrap();
    let router = app_with(store, None);
    let (status, a) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":0,"text":"食べる。"}]}),
    )
    .await;
    assert_eq!(status, 200, "{a}");
    let tokens = a["annotated"]["lines"][0]["tokens"].as_array().unwrap();
    assert!(tokens.iter().any(|t| t["status"] == "no_evidence"));
    let (_, c) = request(
        router,
        "/v2/study/coverage",
        serde_json::json!({"lang":"ja",
    "terms":[{"lemma":"食べる","surface":"食べる","reportable":true}]}),
    )
    .await;
    assert_eq!(c["labels"][0]["status"], "no_evidence");
}

#[tokio::test]
async fn coverage_and_episode_share_the_base_language() {
    let router = app();
    let url = "/v2/study/coverage";
    let terms = serde_json::json!([
        {"lemma":"雨","surface":"雨","reportable":true}
    ]);
    let mut body = serde_json::json!({"lang":"ja", "terms": terms});
    let (code, base) = request(router.clone(), url, body.clone()).await;
    assert_eq!(code, 200);
    body["lang"] = "JA_jp".into();
    let (code, regional) = request(router.clone(), url, body.clone()).await;
    assert_eq!(code, 200);
    assert_eq!(regional, base);
    let compact = serde_json::json!({
        "lang":"ja-JP", "termsKey":base["termsKey"],
        "previous":base["revision"]
    });
    let (code, same) = request(router.clone(), url, compact).await;
    assert_eq!(code, 200);
    assert_eq!(same["revision"], base["revision"]);
    assert!(same.get("labels").is_none());
    body["lang"] = format!("ja-{}", "a".repeat(30)).into();
    assert_eq!(request(router, url, body).await.0, 400);
}

#[tokio::test]
async fn coverage_accepts_an_escaped_list_at_the_decoded_limit() {
    let router = app();
    let url = "/v2/study/coverage";
    let term = serde_json::json!({
        "lemma":"a".repeat(1000), "surface":"a".repeat(1000),
        "reportable":true
    });
    let body = serde_json::json!({"lang":"es","terms":vec![term;250]});
    let raw = body
        .to_string()
        .replace(&"a".repeat(1000), &"\\u0061".repeat(1000));
    assert!(raw.len() > 2 * 1024 * 1024);
    let (code, reply) = request_as(router, url, "learner-a", raw).await;
    assert_eq!(code, 200);
    assert_eq!(reply["labels"].as_array().unwrap().len(), 250);
}

#[tokio::test]
async fn episode_knowledge_uses_anki_and_keeps_merged_grammar_neutral() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let snapshot = serde_json::json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
    "entries":[
        {
            "text":"来る",
            "method":"explicit expression",
            "intervalDays":60,
            "reviewed":true,
            "suspended":false
            },
        {
            "text":"食べる",
            "method":"explicit expression",
            "intervalDays":4,
            "reviewed":true,
            "suspended":false
        }
    ]});
    store
        .watch_context_put("learner-a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let (_, result) = request(
        app_with(store.clone(), None),
        "/v2/study/episode",
        serde_json::json!({
            "episodeId":"ep",
            "lang":"ja",
            "lines":[{"index":0,"text":"来ました。食べました。"}]
        }),
    )
    .await;
    let tokens = result["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap();
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "来").unwrap()["status"],
        "known"
    );
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "食べ").unwrap()["status"],
        "studied"
    );
    let ending = tokens.iter().find(|t| t["text"] == "ました").unwrap();
    assert_eq!(ending["reportable"], false);
    assert!(ending["status"].is_null());
    assert!(store.streams("learner-a", "ja").await.unwrap().1.is_empty());
}

#[tokio::test]
async fn episode_knowledge_ignores_sentences_suspension_and_stale_snapshots() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let now = savi_core::event::now_ms();
    let body = serde_json::json!({
        "episodeId":"ep",
        "lang":"ja",
        "lines":[{"index":0,"text":"来ました。"}]
    });
    for (text, suspended, reviewed, observed, expected) in [
        ("日本に来た", false, true, now, "no_evidence"),
        ("来る", true, true, now, "studied"),
        ("来る", false, false, now, "studied"),
        ("来る", false, true, now - 31 * 86400000, "no_evidence"),
        ("来る", false, true, now + 86400000, "no_evidence"),
    ] {
        let snapshot = serde_json::json!({"lang":"ja",
            "observedAtMs":observed,
        "entries":[
            {
                "text":text,
                "method":"fixture",
                "intervalDays":60,
                "reviewed":reviewed,
                "suspended":suspended
            }
        ]});
        store
            .watch_context_put("learner-a", "anki:ja", &snapshot.to_string())
            .await
            .unwrap();
        let (_, result) = request(
            app_with(store.clone(), None),
            "/v2/study/episode",
            body.clone(),
        )
        .await;
        assert_eq!(
            result["annotated"]["lines"][0]["tokens"][0]["status"],
            expected
        );
    }
    assert!(store.streams("learner-a", "ja").await.unwrap().1.is_empty());
}

#[tokio::test]
async fn coverage_updates_reading_status_without_transcript_download() {
    let store = Arc::new(InMemoryStore::default());
    let router = app_with(store.clone(), None);
    let mut body = serde_json::json!({"lang":"ja",
        "terms":[{"lemma":"来る","surface":"来","reportable":true},
    {"lemma":"ます","surface":"ました","reportable":false}]});
    let (status, before) =
        request(router.clone(), "/v2/study/coverage", body.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(before["labels"][0]["status"], "no_evidence");
    body["previous"] = before["revision"].clone();
    let snapshot = serde_json::json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
    "entries":[
        {
            "text":"来る",
            "method":"explicit expression",
            "intervalDays":60,
            "reviewed":true,
            "suspended":false
        }
    ]});
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/watch-review/knowledge")
                .method("PUT")
                .header("authorization", "Bearer dev:learner-a")
                .header("content-type", "application/json")
                .body(Body::from(snapshot.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let (_, after) =
        request(router.clone(), "/v2/study/coverage", body.clone()).await;
    assert_ne!(after["revision"], before["revision"]);
    assert_eq!(after["labels"][0]["status"], "known");
    assert!(after["labels"][1]["status"].is_null());
    assert!(after.get("annotated").is_none());
    body["previous"] = after["revision"].clone();
    let (_, same) = request(router, "/v2/study/coverage", body).await;
    assert!(same.get("labels").is_none());
    assert_eq!(same["termsKey"], before["termsKey"]);
    assert_eq!(same.as_object().unwrap().len(), 2);
    assert!(same.to_string().len() < 192);
}

#[tokio::test]
async fn japanese_card_rejects_explicit_other_language_before_generation() {
    let (status, _) = request(
        app(),
        "/v2/review/card",
        serde_json::json!({"lang":"es",
        "episodeId":"ep",
        "lineText":"Hola",
        "term":"hola",
    "enrich":true}),
    )
    .await;
    assert_eq!(status, 400);
}
