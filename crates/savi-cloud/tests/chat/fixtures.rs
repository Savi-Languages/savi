use super::*;

pub(super) fn app_with(objects: Option<Arc<dyn ObjectStore>>) -> axum::Router {
    app_on(objects, Arc::new(InMemoryStore::default()))
}

/// Record the scene-practice disclosure as accepted for these users. The
/// in-memory store's futures complete on their first poll, so a sync helper
/// can drive them without a runtime of its own.
fn with_consent(store: &InMemoryStore, users: &[&str]) {
    use savi_cloud::store::Store;
    use std::future::Future;
    use std::task::{Context, Poll, Waker};
    for user in users {
        let fut = store.put_setting(
            user,
            "chatConsent",
            serde_json::json!({
                "acceptedAtMs": 1,
                "version": savi_cloud::chat::CHAT_CONSENT_VERSION
            }),
            1,
        );
        let mut fut = std::pin::pin!(fut);
        match fut.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(r) => {
                r.expect("seed consent");
            }
            Poll::Pending => panic!("the in-memory store never waits"),
        }
    }
}

pub(super) fn app_on(
    objects: Option<Arc<dyn ObjectStore>>,
    store: Arc<InMemoryStore>,
) -> axum::Router {
    // Everyone these tests act as has accepted the disclosure; the one test
    // about refusing without it builds its own store.
    with_consent(&store, &["leon", "khalifa", "bob", "eve"]);
    app_on_unconsented(objects, store)
}

pub(super) fn app_on_unconsented(
    objects: Option<Arc<dyn ObjectStore>>,
    store: Arc<InMemoryStore>,
) -> axum::Router {
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        coverage_cache: Default::default(),
        reading_evidence_cache: Default::default(),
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
        target_locks: Default::default(),
    });
    build_router(state)
}

pub(super) fn app() -> (axum::Router, Arc<InMemoryObjectStore>) {
    let objects = Arc::new(InMemoryObjectStore::new());
    (app_with(Some(objects.clone())), objects)
}

pub(super) async fn send(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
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

pub(super) fn req(
    method: &str,
    uri: &str,
    user: &str,
    body: Option<serde_json::Value>,
) -> Request<Body> {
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

pub(super) fn scene(id: &str) -> serde_json::Value {
    json!({
        "id": id,
        "lang": "es",
        "title": "Check-in",
        "goal": "Check the suitcase through.",
        "targetLemmas": ["maleta", "facturar"],
        "coveredLemmas": ["maleta"],
        "turnCount": 4,
        "startedAtMs": 1_700_000_000_000i64,
        "transcript": { "beats": [{ "speaker": "agent",
             "say": "¿Su pasaporte?" }] }
    })
}

pub(super) fn turn(seq: i32, say: &str) -> serde_json::Value {
    json!({
        "seq": seq,
        "part": { "lines": [{ "say": say }] },
        "coveredLemmas": ["maleta", "facturar"],
        "turnCount": seq + 1,
    })
}

/// The router, its objects, AND its store, for tests that have to reach
/// around the handlers the way someone with table access could.
pub(super) fn app_and_store(
) -> (axum::Router, Arc<InMemoryObjectStore>, Arc<InMemoryStore>) {
    let objects = Arc::new(InMemoryObjectStore::new());
    let store = Arc::new(InMemoryStore::default());
    (app_on(Some(objects.clone()), store.clone()), objects, store)
}
