use super::*;

pub(super) fn app() -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()))
}

pub(super) fn app_with_store(
    store: Arc<dyn savi_cloud::store::Store>,
) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: savi_core::analyzer::AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }))
}

pub(super) async fn call(
    app: &axum::Router,
    user: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if !user.is_empty() {
        req = req.header("authorization", format!("Bearer dev:{user}"));
    }
    let r = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

pub(super) const ID: &str = "7d831788-0a18-4fd4-9c89-c2e2aa382789";

pub(super) fn book() -> Value {
    json!({"id":ID,
        "title":"夜の本",
        "author":"Fixture",
        "lang":"ja",
        "sentences":[{"text":"猫が歩く。",
        "startMs":0,
        "endMs":1500,
    "words":[{"text":"猫","reading":"ねこ","startMs":0,"endMs":500}]}]})
}
