use super::*;

pub(super) fn app() -> axum::Router {
    app_with(Arc::new(InMemoryStore::default()), None)
}

pub(super) fn app_with(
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

pub(super) async fn request(
    app: axum::Router,
    path: &str,
    body: serde_json::Value,
) -> (u16, serde_json::Value) {
    request_as(app, path, "learner-a", body.to_string()).await
}

pub(super) async fn request_as(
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
