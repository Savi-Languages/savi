use super::fixtures::{app, app_with, request};
use super::*;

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
