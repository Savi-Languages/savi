use super::*;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

/// Everything the mock servers saw, in arrival order.
#[derive(Default)]
struct Seen {
    calls: Mutex<Vec<(String, String, Value)>>, // (path, bearer, body)
}

impl Seen {
    fn record(&self, path: &str, headers: &HeaderMap, body: Value) {
        let bearer = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        self.calls
            .lock()
            .unwrap()
            .push((path.to_string(), bearer, body));
    }

    fn paths(&self) -> Vec<String> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .map(|(p, _, _)| p.clone())
            .collect()
    }
}

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    format!("http://{addr}")
}

/// A fake daemon: serves `outbox` from GET /v2/outbox, acks with
/// `ack_status`, and records what it saw.
async fn fake_daemon(
    seen: Arc<Seen>,
    outbox: Value,
    ack_status: StatusCode,
) -> String {
    let get_seen = seen.clone();
    let router = Router::new()
        .route(
            "/v2/outbox",
            get(move |headers: HeaderMap| {
                let seen = get_seen.clone();
                let outbox = outbox.clone();
                async move {
                    seen.record("daemon:/v2/outbox", &headers, Value::Null);
                    assert!(headers.contains_key("x-savi-outbox"));
                    ([("x-savi-outbox", "scoped-v1")], Json(outbox))
                }
            }),
        )
        .route(
            "/v2/outbox/ack",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let seen = seen.clone();
                async move {
                    assert!(headers.contains_key("x-savi-outbox"));
                    seen.record("daemon:/v2/outbox/ack", &headers, body);
                    (ack_status, Json(json!({})))
                }
            }),
        );
    serve(router).await
}

/// A fake cloud: answers POST /v2/events with `status`, records the batch.
async fn fake_cloud(seen: Arc<Seen>, status: StatusCode) -> String {
    let router = Router::new().route(
        "/v2/events",
        post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let seen = seen.clone();
            async move {
                seen.record("cloud:/v2/events", &headers, body);
                (status, Json(json!({ "stored": 0 })))
            }
        }),
    );
    serve(router).await
}

fn client() -> reqwest::Client {
    reqwest::Client::new()
}

async fn drain_once(
    client: &reqwest::Client,
    daemon: &str,
    lan: &str,
    cloud: &str,
    jwt: &str,
) -> Result<usize, DrainError> {
    let state = SyncState::default();
    state.set(jwt.into(), None, cloud.into(), "alice");
    let session = state.snapshot().unwrap();
    drain_cycle(client, daemon, lan, &state, &session).await
}

#[tokio::test]
async fn refuses_legacy_global_outbox() {
    let daemon = serve(Router::new().route(
        "/v2/outbox",
        get(|| async { Json(json!({"sessions": [{"id": "old"}]})) }),
    ))
    .await;
    let seen = Arc::new(Seen::default());
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;
    let result = drain_once(&client(), &daemon, "lan", &cloud, "jwt").await;
    assert!(matches!(result, Err(DrainError::Other(_))));
    assert!(seen.paths().is_empty());
}

#[tokio::test]
async fn switching_during_fetch_prevents_cloud_upload() {
    let state = Arc::new(SyncState::default());
    let switch = state.clone();
    let daemon = serve(Router::new().route(
        "/v2/outbox",
        get(move || async move {
            switch.clear();
            let row = json!({"sessions": [{"id": "old"}]});
            ([("x-savi-outbox", "scoped-v1")], Json(row))
        }),
    ))
    .await;
    let seen = Arc::new(Seen::default());
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;
    state.set("jwt".into(), None, cloud, "alice");
    let session = state.snapshot().unwrap();
    let result = drain_cycle(&client(), &daemon, "lan", &state, &session).await;
    assert!(matches!(result, Err(DrainError::Changed)));
    assert!(seen.paths().is_empty());
}

#[tokio::test]
async fn switching_during_upload_leaves_the_original_batch_pending() {
    let state = Arc::new(SyncState::default());
    let switch = state.clone();
    let cloud = serve(Router::new().route(
        "/v2/events",
        post(move || async move {
            switch.set("jwt-b".into(), None, "test".into(), "bob");
            StatusCode::OK
        }),
    ))
    .await;
    let seen = Arc::new(Seen::default());
    let row = json!({"sessions": [{"id": "old"}]});
    let daemon = fake_daemon(seen.clone(), row, StatusCode::OK).await;
    state.set("jwt-a".into(), None, cloud, "alice");
    let session = state.snapshot().unwrap();
    let result = drain_cycle(&client(), &daemon, "lan", &state, &session).await;
    assert!(matches!(result, Err(DrainError::Changed)));
    assert_eq!(seen.paths(), vec!["daemon:/v2/outbox"]);
}

#[tokio::test]
async fn drains_pushes_then_acks_in_that_order() {
    let seen = Arc::new(Seen::default());
    let batch = json!({
        "encounters": [{ "id": "e1" }, { "id": "e2" }],
        "actions": [{ "id": "a1" }],
    });
    let daemon = fake_daemon(seen.clone(), batch.clone(), StatusCode::OK).await;
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

    let moved = drain_once(&client(), &daemon, "lan-tok", &cloud, "jwt-tok")
        .await
        .unwrap();

    assert_eq!(moved, 3);
    assert_eq!(
        seen.paths(),
        vec![
            "daemon:/v2/outbox",
            "cloud:/v2/events",
            "daemon:/v2/outbox/ack"
        ]
    );
    let calls = seen.calls.lock().unwrap();
    // The events push carries the full batch VERBATIM…
    assert_eq!(calls[1].2, batch);
    // …with the cloud JWT, while the daemon legs use the LAN token.
    assert_eq!(calls[0].1, "Bearer lan-tok");
    assert_eq!(calls[1].1, "Bearer jwt-tok");
    assert_eq!(calls[2].1, "Bearer lan-tok");
    // The ack carries only the ids — including the (empty) sessions.
    assert_eq!(
        calls[2].2,
        json!({
            "encounterIds": ["e1", "e2"],
            "actionIds": ["a1"],
            "sessionIds": []
        })
    );
}

#[tokio::test]
async fn drains_a_sessions_only_batch_so_engaged_time_is_not_stranded() {
    // The trap this guards: `moved` once counted only encounters+actions,
    // so an outbox holding nothing but engagement sessions looked empty
    // and engaged time silently never synced.
    let seen = Arc::new(Seen::default());
    let batch = json!({
        "encounters": [], "actions": [],
        "sessions": [{ "id": "s1" }, { "id": "s2" }],
    });
    let daemon = fake_daemon(seen.clone(), batch.clone(), StatusCode::OK).await;
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

    let moved = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap();

    assert_eq!(moved, 2);
    let calls = seen.calls.lock().unwrap();
    assert_eq!(calls[1].2, batch);
    // And the sessions are ACKED — counting them without acking would pin
    // the drain-until-empty loop on the same two rows forever.
    assert_eq!(
        calls[2].2,
        json!({
            "encounterIds": [],
            "actionIds": [],
            "sessionIds": ["s1", "s2"]
        })
    );
}

#[tokio::test]
async fn tolerates_a_scoped_batch_without_a_sessions_key() {
    let seen = Arc::new(Seen::default());
    let batch = json!({ "encounters": [{ "id": "e1" }], "actions": [] });
    let daemon = fake_daemon(seen.clone(), batch, StatusCode::OK).await;
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

    let moved = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap();
    assert_eq!(moved, 1);
}

#[tokio::test]
async fn no_ops_on_an_empty_outbox_without_touching_the_cloud() {
    let seen = Arc::new(Seen::default());
    let daemon = fake_daemon(
        seen.clone(),
        json!({ "encounters": [], "actions": [] }),
        StatusCode::OK,
    )
    .await;
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

    let moved = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap();

    assert_eq!(moved, 0);
    assert_eq!(seen.paths(), vec!["daemon:/v2/outbox"]); // only the GET
}

#[tokio::test]
async fn does_not_ack_when_the_cloud_push_fails() {
    let seen = Arc::new(Seen::default());
    let daemon = fake_daemon(
        seen.clone(),
        json!({ "encounters": [{ "id": "e1" }], "actions": [] }),
        StatusCode::OK,
    )
    .await;
    let cloud =
        fake_cloud(seen.clone(), StatusCode::INTERNAL_SERVER_ERROR).await;

    let err = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap_err();

    assert!(
        matches!(
            err,
             DrainError::Other(ref m) if m.contains("push failed")
        ),
        "{err:?}"
    );
    assert!(
        !seen.paths().iter().any(|p| p.contains("ack")),
        "a failed push must leave the rows pending"
    );
}

#[tokio::test]
async fn a_cloud_401_is_unauthorized_not_a_generic_failure() {
    // The distinction matters: Unauthorized asks the webview for a fresh
    // token; a generic failure just waits out the interval.
    let seen = Arc::new(Seen::default());
    let daemon = fake_daemon(
        seen.clone(),
        json!({ "encounters": [{ "id": "e1" }], "actions": [] }),
        StatusCode::OK,
    )
    .await;
    let cloud = fake_cloud(seen.clone(), StatusCode::UNAUTHORIZED).await;

    let err = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap_err();

    assert!(matches!(err, DrainError::Unauthorized), "{err:?}");
    assert!(!seen.paths().iter().any(|p| p.contains("ack")));
}

#[tokio::test]
async fn a_rejected_ack_is_an_error_not_silent_progress() {
    // The rows ARE cloud-side (idempotent push; the retry is harmless) —
    // only the reported progress is withheld, because "moved N" past a
    // rejected ack is how a wedged outbox wears three working legs.
    let seen = Arc::new(Seen::default());
    let daemon = fake_daemon(
        seen.clone(),
        json!({
            "encounters": [{ "id": "e1" }],
            "actions": [],
            "sessions": []
        }),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

    let err = drain_once(&client(), &daemon, "lan", &cloud, "jwt")
        .await
        .unwrap_err();

    assert!(
        matches!(err,
        DrainError::Other(ref m) if m.contains("ack failed: HTTP 500")),
        "{err:?}"
    );
    // The push DID happen before the ack was refused.
    assert!(seen.paths().iter().any(|p| p.contains("/v2/events")));
}

#[test]
fn staleness_has_a_margin_and_no_expiry_means_trust_until_401() {
    let session = |at: Option<i64>| CloudSession {
        handle: "h".into(),
        access_token: "t".into(),
        expires_at_epoch_s: at,
        cloud_base: "https://cloud.example".into(),
    };
    assert!(session(Some(1_000 + STALE_MARGIN_S - 1)).is_stale(1_000));
    assert!(!session(Some(1_000 + STALE_MARGIN_S + 1)).is_stale(1_000));
    assert!(
        session(Some(900)).is_stale(1_000),
        "already expired is stale"
    );
    assert!(!session(None).is_stale(i64::MAX - 1));
}
