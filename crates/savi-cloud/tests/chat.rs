//! `/v2/chat/sessions` over the in-memory store + `InMemoryObjectStore`
//! (SV-10): the round trip, user isolation, and the promises a delete button
//! has to keep.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::objects::{InMemoryObjectStore, ObjectStore};
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app_with(objects: Option<Arc<dyn ObjectStore>>) -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        distribution_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

fn app() -> (axum::Router, Arc<InMemoryObjectStore>) {
    let objects = Arc::new(InMemoryObjectStore::new());
    (app_with(Some(objects.clone())), objects)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, body)
}

fn req(method: &str, uri: &str, user: &str, body: Option<serde_json::Value>) -> Request<Body> {
    let b = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"));
    match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    }
}

fn scene(id: &str) -> serde_json::Value {
    json!({
        "id": id,
        "lang": "es",
        "title": "Check-in",
        "goal": "Check the suitcase through.",
        "targetLemmas": ["maleta", "facturar"],
        "coveredLemmas": ["maleta"],
        "turnCount": 4,
        "startedAtMs": 1_700_000_000_000i64,
        "transcript": { "beats": [{ "speaker": "agent", "say": "¿Su pasaporte?" }] }
    })
}

#[tokio::test]
async fn save_list_get_delete_round_trip() {
    let (app, objects) = app();

    let (status, created) = send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["targetLemmas"], json!(["maleta", "facturar"]));
    assert_eq!(created["turnCount"], 4);

    // The listing is metadata only — no transcript rides along.
    let (status, listed) = send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
    assert!(listed["sessions"][0].get("transcript").is_none());

    let (status, detail) = send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"]["beats"][0]["say"], "¿Su pasaporte?");
    assert_eq!(detail["title"], "Check-in");

    let (status, _) = send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(objects.keys().is_empty(), "the transcript must go with the row");
}

#[tokio::test]
async fn deleting_a_scene_removes_the_transcript_not_just_the_row() {
    // The failure this guards against is silent: the scene vanishes from the
    // list while the conversation sits in a bucket forever.
    let (app, objects) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    assert_eq!(objects.keys().len(), 1);
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert!(objects.keys().is_empty());
}

#[tokio::test]
async fn saving_again_replaces_rather_than_duplicating() {
    // A scene is saved repeatedly as it is played.
    let (app, objects) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;

    let mut later = scene("s1");
    later["turnCount"] = json!(9);
    later["outcome"] = json!("succeeded");
    later["transcript"] = json!({ "beats": [{ "speaker": "agent", "say": "Listo." }] });
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(later))).await;

    let (_, listed) = send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(listed["sessions"][0]["turnCount"], 9);
    assert_eq!(listed["sessions"][0]["outcome"], "succeeded");
    assert_eq!(objects.keys().len(), 1, "one scene, one object");

    let (_, detail) = send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(detail["transcript"]["beats"][0]["say"], "Listo.");
}

#[tokio::test]
async fn another_users_scene_is_404_not_403() {
    // 403 would confirm the scene exists.
    let (app, _) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;

    let (status, _) = send(&app, req("GET", "/v2/chat/sessions/s1", "khalifa", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = send(&app, req("DELETE", "/v2/chat/sessions/s1", "khalifa", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (_, listed) = send(&app, req("GET", "/v2/chat/sessions", "khalifa", None)).await;
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn one_users_delete_cannot_remove_anothers_transcript() {
    let (app, objects) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "khalifa", None)).await;
    assert_eq!(objects.keys().len(), 1, "leon's transcript must survive");
}

#[tokio::test]
async fn scenes_list_newest_first_and_filter_by_language() {
    let (app, _) = app();
    let mut old = scene("old");
    old["startedAtMs"] = json!(1000);
    let mut recent = scene("recent");
    recent["startedAtMs"] = json!(9000);
    let mut other = scene("ja");
    other["lang"] = json!("ja");
    other["startedAtMs"] = json!(5000);

    for s in [old, recent, other] {
        send(&app, req("POST", "/v2/chat/sessions", "leon", Some(s))).await;
    }

    let (_, all) = send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    let ids: Vec<&str> = all["sessions"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["recent", "ja", "old"]);

    let (_, es) = send(&app, req("GET", "/v2/chat/sessions?lang=es", "leon", None)).await;
    assert_eq!(es["sessions"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn an_oversized_transcript_is_413() {
    let (app, objects) = app();
    let mut big = scene("s1");
    big["transcript"] = json!({ "blob": "x".repeat(savi_cloud::chat::MAX_TRANSCRIPT_BYTES + 100) });
    let (status, _) = send(&app, req("POST", "/v2/chat/sessions", "leon", Some(big))).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(objects.keys().is_empty(), "nothing should have been written");
}

#[tokio::test]
async fn a_deployment_without_object_storage_answers_501() {
    let app = app_with(None);
    let (status, _) = send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn scene_routes_require_auth() {
    let (app, _) = app();
    let res = app
        .oneshot(Request::builder().uri("/v2/chat/sessions").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_row_whose_object_vanished_still_opens() {
    // A row can outlive its object — a failed write, a manual cleanup. Saying
    // "this scene has no transcript" beats a 500 on the resume list.
    let (app, objects) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    objects.delete("chat/leon/s1.json").unwrap();

    let (status, detail) = send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"], serde_json::Value::Null);
    assert_eq!(detail["title"], "Check-in");
}

#[tokio::test]
async fn a_transcript_is_stored_under_its_owner() {
    // Keys are namespaced by user, so a listing or a cleanup can never mix two
    // people's conversations.
    let (app, objects) = app();
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(scene("s1")))).await;
    assert_eq!(objects.keys(), vec!["chat/leon/s1.json"]);
}
