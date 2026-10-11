//! Prevent a main-based rollout from silently deleting routes already used by
//! clients.
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use std::sync::Arc;
use tower::ServiceExt;

#[tokio::test]
async fn existing_live_routes_remain_authenticated_instead_of_becoming_404s() {
    let app = build_router(Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: Default::default(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }));
    for (method, path) in [
        ("POST", "/v2/tokenize"),
        ("POST", "/v2/study/episode"),
        ("GET", "/v2/dict/ja/test"),
        ("POST", "/v2/review/card"),
        ("GET", "/v2/reading"),
        ("POST", "/v2/reading"),
        ("GET", "/v2/reading/test"),
        ("PUT", "/v2/reading/test"),
        ("GET", "/v2/reading/test/evidence"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::UNAUTHORIZED,
            "{method} {path}"
        );
    }
}
