use super::fixtures::{app, app_with_state, get, post, send, T0};
use super::*;

#[tokio::test]
async fn replayed_ids_cannot_replace_saved_events() {
    let app = app();
    let data: serde_json::Value = serde_json::from_str(include_str!(
        "../../../savi-core/tests/wire.json"
    ))
    .unwrap();
    let mut batch = data["batch"].clone();
    batch["reviews"] = serde_json::json!([]);
    batch["sessions"] = serde_json::json!([]);
    for stored in [2, 0] {
        let request = post("/v2/events", batch.clone());
        let (status, body) = send(&app, request).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["stored"], stored);
        batch["actions"][0]["lemma"] = "other".into();
        batch["encounters"][0]["surface"] = "other".into();
    }
    let (status, report) = send(&app, get("/v2/words/es/report")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["wordBox"][0]["lemma"], "casa", "{report}");
    assert!(!report.to_string().contains("other"));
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
async fn event_batches_cannot_claim_server_playback_keys() {
    let (app, state) = app_with_state();
    let id = "savi.heard.v1:5a4d466f-4601-5fc0-919a-787d1967606b";
    let event = |id: &str| {
        serde_json::json!({
            "id":id,"lang":"es","surface":"perro",
            "occurredAtMs":T0,"createdAtMs":T0
        })
    };
    let batch = serde_json::json!({
        "encounters":[event("ordinary"),event(id)]
    });
    let mut req = post("/v2/events", batch);
    req.headers_mut()
        .insert(header::AUTHORIZATION, "Bearer dev:other".parse().unwrap());
    assert_eq!(send(&app, req).await.0, StatusCode::BAD_REQUEST);
    assert!(state
        .store
        .streams("other", "es")
        .await
        .unwrap()
        .0
        .is_empty());
}
