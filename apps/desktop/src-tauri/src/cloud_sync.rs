// The cloud sync loop — the SHELL's clock, not the webview's (savi#40).
//
// The outbox drain used to run on a webview `setInterval` in an app whose
// resting state is a hidden tray window. macOS suspends a hidden WKWebView's
// timers, so sync ran only while the window was visible — three weeks of
// watching stayed local before anyone noticed, and every layer of the failure
// was silent. The schedule now lives here, on a tokio interval that does not
// care whether a window exists.
//
// Division of labor:
// - The WEBVIEW still owns the Supabase session (sign-in, refresh, persistence)
//   and hands each fresh access token over IPC (`sync_set_session`). The shell
//   holds it in memory only — nothing new touches disk, and the daemon stays
//   credential-free per the auth decision doc.
// - The SHELL owns the schedule and the drain itself: GET the daemon's outbox,
//   POST it to the cloud, ack the daemon — strictly in that order, so an ack
//   only ever follows a stored batch. Push is idempotent on client UUIDs, so a
//   crash between push and ack re-pushes harmlessly.
// - When the token is about to expire (or the cloud rejects it), the shell asks
//   the webview to refresh (`savi://cloud-token-stale`). Event delivery is an
//   explicit JS evaluation, which — unlike timers — runs in a hidden webview
//   (the capture-warning relay already depends on this).
// - The same clock wakes the webview's Drive upload loop (`savi://drive-tick`),
//   which is too entangled with the Drive client + settings UI to move here.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_http::reqwest;

/// Drain cadence. The webview loop polled at 30s; keep it.
const POLL: Duration = Duration::from_secs(30);
/// Emit the Drive wake every Nth tick — the webview loop polled Drive at 60s,
/// and each Drive cycle costs real Google API list calls.
const DRIVE_WAKE_EVERY: u64 = 2;
/// A token this close to expiry is refreshed rather than spent: the drain can
/// take a while on a big backlog, and a mid-drain expiry would burn a cycle on
/// a guaranteed 401.
const STALE_MARGIN_S: i64 = 60;
/// Matches the webview loop's page size (and the daemon's own cap).
const OUTBOX_LIMIT: u32 = 500;

/// The signed-in account's cloud credential, as last handed over by the
/// webview. Memory only, by design.
#[derive(Clone)]
pub struct CloudSession {
    handle: String,
    pub access_token: String,
    /// Supabase `expires_at` (epoch seconds). `None` = trust it until a 401.
    pub expires_at_epoch_s: Option<i64>,
    /// The cloud base URL the webview would have pushed to (`api.baseUrl`) —
    /// passed over so the two sides can never drift to different hosts.
    pub cloud_base: String,
}

impl CloudSession {
    pub(crate) fn is_stale(&self, now_epoch_s: i64) -> bool {
        match self.expires_at_epoch_s {
            Some(at) => at - now_epoch_s < STALE_MARGIN_S,
            None => false,
        }
    }
}

/// Shared between the IPC commands (webview → here) and the loop.
#[derive(Default)]
pub struct SyncState {
    outbox: savi_daemon::outbox::OutboxSession,
    session: Mutex<Option<CloudSession>>,
    /// Rings on every session change so a fresh sign-in drains immediately
    /// instead of waiting out the poll interval.
    nudge: tokio::sync::Notify,
}

impl SyncState {
    pub fn new(outbox: savi_daemon::outbox::OutboxSession) -> Self {
        Self {
            outbox,
            ..Default::default()
        }
    }

    pub fn set(
        &self,
        access_token: String,
        expires_at_epoch_s: Option<i64>,
        cloud_base: String,
        user_id: &str,
    ) {
        let mut current = self.session.lock().unwrap();
        let handle = self.outbox.bind(&cloud_base, user_id);
        *current = Some(CloudSession {
            access_token,
            expires_at_epoch_s,
            cloud_base,
            handle,
        });
        self.nudge.notify_one();
    }

    pub fn clear(&self) {
        let mut current = self.session.lock().unwrap();
        self.outbox.clear();
        *current = None;
        self.nudge.notify_one();
    }

    fn ensure_current(&self, session: &CloudSession) -> Result<(), DrainError> {
        let current = self.session.lock().unwrap();
        if current.as_ref().is_some_and(|s| s.handle == session.handle) {
            Ok(())
        } else {
            Err(DrainError::Changed)
        }
    }

    pub(crate) fn matches(&self, session: &CloudSession) -> bool {
        self.session.lock().unwrap().as_ref().is_some_and(|s| {
            s.handle == session.handle && s.access_token == session.access_token
        })
    }

    pub(crate) fn snapshot(&self) -> Option<CloudSession> {
        self.session.lock().unwrap().clone()
    }
}

// ── The drain itself ────────────────────────────────────────────────────────

#[derive(Debug)]
pub(crate) enum DrainError {
    Changed,
    /// The cloud rejected the account token — refresh it, don't retry blindly.
    Unauthorized,
    /// Anything else (daemon/cloud unreachable, non-auth HTTP failure).
    Other(String),
}

impl std::fmt::Display for DrainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DrainError::Changed => write!(f, "session changed"),
            DrainError::Unauthorized => {
                write!(f, "cloud rejected the account token")
            }
            DrainError::Other(msg) => write!(f, "{msg}"),
        }
    }
}

/// One batch off `GET /v2/outbox`: the verbatim body (pushed to the cloud
/// untouched) plus the per-stream ids needed for the ack.
struct OutboxBatch {
    body: serde_json::Value,
    encounter_ids: Vec<String>,
    action_ids: Vec<String>,
    session_ids: Vec<String>,
}

impl OutboxBatch {
    /// Counts ARRAY LENGTHS, not extracted ids, mirroring the webview loop it
    /// replaces — and it must count EVERY stream: a zero means "outbox empty"
    /// and skips the push, so an uncounted stream would silently never sync
    /// (engagement sessions were stranded exactly that way once).
    fn moved(&self) -> usize {
        stream_len(&self.body, "encounters")
            + stream_len(&self.body, "actions")
            + stream_len(&self.body, "sessions")
    }
}

fn stream_len(body: &serde_json::Value, key: &str) -> usize {
    body.get(key).and_then(|v| v.as_array()).map_or(0, Vec::len)
}

/// Ids of one stream; a daemon older than this shell omits arrays it doesn't
/// know about, and that must read as "empty", not wedge the whole drain.
fn stream_ids(body: &serde_json::Value, key: &str) -> Vec<String> {
    body.get(key)
        .and_then(|v| v.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    row.get("id").and_then(|id| id.as_str()).map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn fetch_outbox(
    client: &reqwest::Client,
    daemon_base: &str,
    daemon_token: &str,
    handle: &str,
) -> Result<OutboxBatch, DrainError> {
    let daemon = daemon_base.trim_end_matches('/');
    let res = client
        .get(format!("{daemon}/v2/outbox?limit={OUTBOX_LIMIT}"))
        .header("x-savi-outbox", handle)
        .bearer_auth(daemon_token)
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    if !res.status().is_success() {
        return Err(DrainError::Other(format!(
            "outbox drain failed: HTTP {}",
            res.status().as_u16()
        )));
    }
    // Older daemons ignore the capability and return a global outbox.
    if !res
        .headers()
        .get("x-savi-outbox")
        .is_some_and(|h| h == "scoped-v1")
    {
        return Err(DrainError::Other("unscoped outbox".into()));
    }
    // The plugin's re-exported reqwest ships without its `json` feature —
    // explicit bytes + serde_json instead of a second reqwest dependency.
    let bytes = res
        .bytes()
        .await
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    let body: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    Ok(OutboxBatch {
        encounter_ids: stream_ids(&body, "encounters"),
        action_ids: stream_ids(&body, "actions"),
        session_ids: stream_ids(&body, "sessions"),
        body,
    })
}

/// One drain cycle: pull the daemon's pending outbox, push it to the cloud,
/// then ack the daemon. Returns how many events moved (0 = outbox empty). The
/// ack is skipped on a failed push, leaving the rows pending for the next
/// cycle; a failed ACK is an error too — the rows are safely cloud-side
/// (idempotent push), but reporting progress past a rejected ack is how a
/// wedged outbox hides behind three "working" legs.
pub(crate) async fn drain_cycle(
    client: &reqwest::Client,
    daemon_base: &str,
    daemon_token: &str,
    state: &SyncState,
    session: &CloudSession,
) -> Result<usize, DrainError> {
    state.ensure_current(session)?;
    let batch =
        fetch_outbox(client, daemon_base, daemon_token, &session.handle)
            .await?;
    state.ensure_current(session)?;
    let moved = batch.moved();
    if moved == 0 {
        return Ok(0);
    }

    let cloud = session.cloud_base.trim_end_matches('/');
    let push = client
        .post(format!("{cloud}/v2/events"))
        .bearer_auth(&session.access_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(
            serde_json::to_vec(&batch.body).expect("outbox JSON re-serializes"),
        )
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("cloud push failed: {e}")))?;
    state.ensure_current(session)?;
    if push.status() == reqwest::StatusCode::UNAUTHORIZED
        || push.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(DrainError::Unauthorized);
    }
    if !push.status().is_success() {
        return Err(DrainError::Other(format!(
            "cloud push failed: HTTP {}",
            push.status().as_u16()
        )));
    }

    let daemon = daemon_base.trim_end_matches('/');
    let ack_body = serde_json::json!({
        "encounterIds": batch.encounter_ids,
        "actionIds": batch.action_ids,
        "sessionIds": batch.session_ids,
    });
    let ack = client
        .post(format!("{daemon}/v2/outbox/ack"))
        .header("x-savi-outbox", &session.handle)
        .bearer_auth(daemon_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&ack_body).expect("ack JSON serializes"))
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("outbox ack failed: {e}")))?;
    if !ack.status().is_success() {
        return Err(DrainError::Other(format!(
            "outbox ack failed: HTTP {}",
            ack.status().as_u16()
        )));
    }
    Ok(moved)
}

// ── The loop ────────────────────────────────────────────────────────────────

pub(crate) fn now_epoch_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn emit_to_main(app: &AppHandle, event: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(event, ());
    }
}

/// The tray's one-glance answer to "is my data reaching the cloud?" — the
/// wedge this replaces was invisible precisely because nothing anywhere said
/// "N events waiting". State TRANSITIONS also go to stderr (one line per
/// change, never per tick), so the dev terminal narrates "signed out → up to
/// date → retrying…" without scrolling 2 880 heartbeat lines a day.
fn set_status(status: &MenuItem<Wry>, last: &mut String, text: &str) {
    if *last != text {
        let prev = if last.is_empty() {
            "starting"
        } else {
            last.as_str()
        };
        eprintln!("[savi] cloud sync: {prev} → {text}");
        *last = text.to_string();
    }
    let _ = status.set_text(format!("Cloud sync: {text}"));
}

async fn tick(
    client: &reqwest::Client,
    app: &AppHandle,
    daemon_base: &str,
    daemon_token: &str,
    state: &SyncState,
    status: &MenuItem<Wry>,
    last_status: &mut String,
) -> bool {
    let Some(session) = state.snapshot() else {
        set_status(status, last_status, "signed out");
        return false;
    };

    if session.is_stale(now_epoch_s()) {
        emit_to_main(app, "savi://cloud-token-stale");
        set_status(status, last_status, "waiting for a fresh sign-in token");
        return true;
    }

    let mut total = 0usize;
    loop {
        match drain_cycle(client, daemon_base, daemon_token, state, &session)
            .await
        {
            Ok(0) => {
                if total > 0 {
                    eprintln!("[savi] cloud sync: pushed {total} event(s)");
                }
                set_status(status, last_status, "up to date");
                return false;
            }
            Ok(n) => total += n,
            Err(DrainError::Changed) => return false,
            Err(DrainError::Unauthorized) => {
                // The token died before its expiry said it would (revocation,
                // clock skew). Same recovery as staleness: ask the webview.
                emit_to_main(app, "savi://cloud-token-stale");
                set_status(
                    status,
                    last_status,
                    "waiting for a fresh sign-in token",
                );
                return true;
            }
            Err(e) => {
                eprintln!(
                    "[savi] cloud sync: {e} — events stay queued; \
                     retrying next tick"
                );
                set_status(status, last_status, "retrying…");
                return false;
            }
        }
    }
}

/// Spawn the loop. Runs for the life of the process: polls, drains while a
/// session is present, and rings early when the webview hands a session over.
pub fn spawn_loop(
    app: AppHandle,
    daemon_base: String,
    daemon_token: String,
    state: Arc<SyncState>,
    status: MenuItem<Wry>,
) {
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::builder()
            // Generous on purpose: a batch of 500 once took 155s server-side,
            // and the client timeout that "protected" against that was one of
            // the three silent layers of the sync wedge (savi#38).
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(180))
            .build()
            .expect("reqwest client");
        let mut ticks: u64 = 0;
        let mut last_status = String::new();
        loop {
            let refresh_requested = tick(
                &client,
                &app,
                &daemon_base,
                &daemon_token,
                &state,
                &status,
                &mut last_status,
            )
            .await;
            // Wake the webview's Drive upload loop on the shell's clock too —
            // its own interval suspends with the hidden window just like the
            // old drain did. Harmless when nothing is listening yet.
            if ticks % DRIVE_WAKE_EVERY == 0 {
                emit_to_main(&app, "savi://drive-tick");
            }
            ticks += 1;
            if refresh_requested {
                // Ignore nudges until the backoff expires. A stale token may
                // be handed back by Supabase unchanged, and immediately
                // re-nudging here otherwise creates an unbounded refresh loop.
                tokio::time::sleep(POLL).await;
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(POLL) => {}
                    _ = state.nudge.notified() => {}
                }
            }
        }
    });
}

// ── Tests ───────────────────────────────────────────────────────────────────
//
// Ports of the webview loop's vitest suite (the deleted sync.test.ts), against
// real local HTTP servers: the drain's contract — order, verbatim body, which
// bearer goes to which leg, ack discipline — survived the move to Rust.

#[cfg(test)]
mod drain_tests {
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
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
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
        let result =
            drain_cycle(&client(), &daemon, "lan", &state, &session).await;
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
        let result =
            drain_cycle(&client(), &daemon, "lan", &state, &session).await;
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
        let daemon =
            fake_daemon(seen.clone(), batch.clone(), StatusCode::OK).await;
        let cloud = fake_cloud(seen.clone(), StatusCode::OK).await;

        let moved =
            drain_once(&client(), &daemon, "lan-tok", &cloud, "jwt-tok")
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
        let daemon =
            fake_daemon(seen.clone(), batch.clone(), StatusCode::OK).await;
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
}
