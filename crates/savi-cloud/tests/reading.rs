use std::sync::Arc;
use axum::{body::Body, http::{Request, StatusCode}};
use http_body_util::BodyExt;
use tower::ServiceExt;
use savi_cloud::{AppState, build_router, auth::Auth, store::InMemoryStore};
use serde_json::{json, Value};

fn app() -> axum::Router {
    build_router(Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()), deck_cache: Default::default(),
        distribution_cache: Default::default(), target_locks: Default::default(),
        analyzers: savi_core::analyzer::AnalyzerRegistry::new(), auth: Auth::Dev,
        drive: None, ai: None, posters: None, media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    }))
}
async fn call(app: &axum::Router, user: &str, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path).header("content-type", "application/json");
    if !user.is_empty() { req = req.header("authorization", format!("Bearer dev:{user}")); }
    let r = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
const ID: &str = "7d831788-0a18-4fd4-9c89-c2e2aa382789";
fn book() -> Value { json!({"id":ID,"title":"夜の本","author":"Fixture","lang":"ja","sentences":[{"text":"猫が歩く。","startMs":0,"endMs":1500,"words":[{"text":"猫","reading":"ねこ","startMs":0,"endMs":500}]}]}) }

#[tokio::test]
async fn reading_roundtrip_idempotency_isolation_and_optimistic_progress() {
    let app = app(); let path = format!("/v2/reading/{ID}");
    assert_eq!(call(&app,"","GET","/v2/reading",Value::Null).await.0,StatusCode::UNAUTHORIZED);
    let (status, saved) = call(&app,"a","POST","/v2/reading",book()).await;
    assert_eq!(status,StatusCode::CREATED,"{saved}");
    assert_eq!(saved["version"],1);
    assert_eq!(call(&app,"a","POST","/v2/reading",book()).await.0,StatusCode::OK);
    let mut changed=book(); changed["title"]=json!("different");
    assert_eq!(call(&app,"a","POST","/v2/reading",changed).await.0,StatusCode::CONFLICT);
    assert_eq!(call(&app,"b","GET",&path,Value::Null).await.0,StatusCode::NOT_FOUND);
    assert_eq!(call(&app,"b","GET","/v2/reading",Value::Null).await.1["books"],json!([]));
    let state=json!({"expectedVersion":1,"progress":{"sentence":0,"audioMs":800,"finished":false,"archived":false,"bookmarks":[0],"audioFileId":null}});
    let (status, updated)=call(&app,"a","PUT",&path,state.clone()).await;
    assert_eq!(status,StatusCode::OK,"{updated}"); assert_eq!(updated["version"],2);
    assert_eq!(call(&app,"a","PUT",&path,state).await.0,StatusCode::CONFLICT);
    let (_, got)=call(&app,"a","GET",&path,Value::Null).await;
    assert_eq!(got["progress"]["audioMs"],800);
    assert_eq!(got["document"]["sentences"][0]["words"][0]["reading"],"ねこ");
    let list=call(&app,"a","GET","/v2/reading",Value::Null).await.1;
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn reading_rejects_invalid_documents_and_progress() {
    let app=app();
    for field in ["title","lang"] {
        let mut b=book(); b[field]=json!("");
        assert_eq!(call(&app,"a","POST","/v2/reading",b).await.0,StatusCode::BAD_REQUEST);
    }
    for sentences in [json!([]),json!([{"text":"x","startMs":200,"endMs":100}]),json!([{"text":"x","startMs":0}]),json!([{"text":"x","startMs":0,"endMs":100,"words":[{"text":"y","startMs":0,"endMs":200}]}])] {
        let mut b=book(); b["sentences"]=sentences;
        assert_eq!(call(&app,"a","POST","/v2/reading",b).await.0,StatusCode::BAD_REQUEST);
    }
    call(&app,"a","POST","/v2/reading",book()).await;
    assert_eq!(call(&app,"a","PUT",&format!("/v2/reading/{ID}"),json!({"expectedVersion":1,"progress":{"sentence":999,"audioMs":0}})).await.0,StatusCode::BAD_REQUEST);
}
