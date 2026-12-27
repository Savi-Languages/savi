//! HTTP tests for the Google Drive token broker (`/v2/drive/*`) with the
//! in-memory store + FakeGoogle: the full dance, single-use/expired state,
//! sealed-at-rest storage, mint caching, revocation, disconnect — and the
//! standing invariant that the refresh token never appears in any response.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::crypto::TokenKey;
use savi_cloud::drive::DriveState;
use savi_cloud::google::{FakeGoogle, OAuthClient};
use savi_cloud::store::{InMemoryStore, Store};
use savi_cloud::{build_router, AppState};

struct Harness {
    app: axum::Router,
    store: Arc<InMemoryStore>,
    google: Arc<FakeGoogle>,
}

fn key() -> TokenKey {
    TokenKey::from_base64(&B64.encode([42u8; 32])).unwrap()
}

fn harness() -> Harness {
    let store = Arc::new(InMemoryStore::default());
    let google = Arc::new(FakeGoogle::default());
    let drive = DriveState::new(
        OAuthClient {
            client_id: "test-client".into(),
            client_secret: "test-secret".into(),
            redirect_url: "https://savi.test/v2/drive/oauth/callback".into(),
        },
        key(),
        google.clone(),
    );
    let state = Arc::new(AppState {
        store: store.clone(),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: Some(Arc::new(drive)),
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    Harness {
        app: build_router(state),
        store,
        google,
    }
}

fn unconfigured_app() -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, String) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

fn authed(method: &str, uri: &str, user: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .body(Body::empty())
        .unwrap()
}

/// Run the start→callback half of the dance for `user` — the part any browser
/// can complete. Returns the state nonce used. Does NOT confirm.
async fn dance(h: &Harness, user: &str) -> String {
    let (status, body) =
        send(&h.app, authed("POST", "/v2/drive/oauth/start", user)).await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    let auth_url = url::Url::parse(json["authUrl"].as_str().unwrap()).unwrap();
    let nonce = auth_url
        .query_pairs()
        .find(|(k, _)| k == "state")
        .map(|(_, v)| v.into_owned())
        .expect("consent URL carries state");

    let cb = format!("/v2/drive/oauth/callback?state={nonce}&code=good-code");
    let (status, body) = send(
        &h.app,
        Request::builder().uri(cb).body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "callback: {body}");
    assert!(
        body.contains("confirm"),
        "callback page must direct back to the app: {body}"
    );
    nonce
}

/// The full flow including the in-app confirmation.
async fn connect(h: &Harness, user: &str) -> String {
    let nonce = dance(h, user).await;
    let (status, body) =
        send(&h.app, authed("POST", "/v2/drive/confirm", user)).await;
    assert_eq!(status, StatusCode::OK, "confirm: {body}");
    nonce
}

#[tokio::test]
async fn full_dance_stores_a_sealed_token_and_mints_after_confirm() {
    let h = harness();
    dance(&h, "leon").await;

    // At rest: the stored blob must be ciphertext, decryptable with our key.
    let row = h
        .store
        .drive_token_get("leon")
        .await
        .unwrap()
        .expect("row stored");
    let plain = b"refresh-for-good-code";
    assert!(
        !row.refresh_token_enc
            .windows(plain.len())
            .any(|w| w == plain),
        "refresh token must not be stored in plaintext"
    );
    let opened =
        savi_cloud::crypto::open(&key(), &row.refresh_token_enc).unwrap();
    assert_eq!(opened, plain);

    // Pre-confirm: status pending (with the linked account visible), no mint.
    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/status", "leon")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("\"connected\":false"), "{body}");
    assert!(body.contains("\"pendingConfirmation\":true"), "{body}");
    assert!(
        body.contains("fake-user@gmail.com"),
        "the linked account must be shown: {body}"
    );
    let (status, _) =
        send(&h.app, authed("GET", "/v2/drive/token", "leon")).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "unconfirmed links must not mint"
    );

    // Confirm → connected, and minting works (one refresh, then cached).
    let (status, body) =
        send(&h.app, authed("POST", "/v2/drive/confirm", "leon")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body.contains("fake-user@gmail.com"), "{body}");
    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/status", "leon")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("\"connected\":true"), "{body}");

    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/token", "leon")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["accessToken"], "minted-for-good-code");
    assert_eq!(h.google.refreshes.load(Ordering::SeqCst), 1);

    // Second mint served from the cache.
    send(&h.app, authed("GET", "/v2/drive/token", "leon")).await;
    assert_eq!(
        h.google.refreshes.load(Ordering::SeqCst),
        1,
        "cache must serve repeat mints"
    );
}

/// The account-linking-CSRF scenario the confirm step exists for: someone
/// OTHER than the initiating user completes the callback (with their own
/// Google account). The victim must end up with a visibly-pending foreign
/// link that mints nothing and is trivially rejected.
#[tokio::test]
async fn attacker_completed_callback_stays_pending_and_rejectable() {
    let h = harness();
    // Victim starts; the callback is completed out-of-band (no victim JWT).
    dance(&h, "victim").await;

    // Nothing usable came out of it: pending, no minting.
    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/status", "victim")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("\"pendingConfirmation\":true"), "{body}");
    let (status, _) =
        send(&h.app, authed("GET", "/v2/drive/token", "victim")).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // The victim sees a Google account they don't recognize and rejects.
    let (status, _) =
        send(&h.app, authed("DELETE", "/v2/drive", "victim")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(h.store.drive_token_get("victim").await.unwrap().is_none());

    // With no pending row, confirm has nothing to act on.
    let (status, _) =
        send(&h.app, authed("POST", "/v2/drive/confirm", "victim")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn no_response_ever_contains_the_refresh_token() {
    let h = harness();
    connect(&h, "leon").await;
    // Sweep every drive route (and settings for good measure) — the refresh
    // token plaintext must never appear in any body.
    for req in [
        authed("GET", "/v2/drive/token", "leon"),
        authed("GET", "/v2/drive/status", "leon"),
        authed("GET", "/v2/settings", "leon"),
        authed("DELETE", "/v2/drive", "leon"),
    ] {
        let (_, body) = send(&h.app, req).await;
        assert!(
            !body.contains("refresh-for"),
            "refresh token leaked: {body}"
        );
    }
}

#[tokio::test]
async fn state_is_single_use_and_binds_the_dance() {
    let h = harness();
    let nonce = connect(&h, "leon").await;

    // Replaying the same state must fail (already consumed).
    let cb = format!("/v2/drive/oauth/callback?state={nonce}&code=good-code");
    let (status, body) = send(
        &h.app,
        Request::builder().uri(cb).body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");

    // A made-up state never works.
    let (status, _) = send(
        &h.app,
        Request::builder()
            .uri("/v2/drive/oauth/callback?state=forged&code=good-code")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn expired_state_is_rejected() {
    let h = harness();
    // Plant a state row 11 minutes in the past, directly via the store.
    let past = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        - 11 * 60 * 1000;
    h.store
        .oauth_state_put("old-state", "leon", "verifier", past)
        .await
        .unwrap();

    let (status, body) = send(
        &h.app,
        Request::builder()
            .uri("/v2/drive/oauth/callback?state=old-state&code=good-code")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("expired"), "{body}");
    assert!(
        h.store.drive_token_get("leon").await.unwrap().is_none(),
        "no token stored"
    );
}

#[tokio::test]
async fn user_denial_at_consent_stores_nothing() {
    let h = harness();
    let (_, body) =
        send(&h.app, authed("POST", "/v2/drive/oauth/start", "leon")).await;
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    let auth_url = url::Url::parse(json["authUrl"].as_str().unwrap()).unwrap();
    let nonce = auth_url
        .query_pairs()
        .find(|(k, _)| k == "state")
        .map(|(_, v)| v.into_owned())
        .unwrap();

    let cb =
        format!("/v2/drive/oauth/callback?state={nonce}&error=access_denied");
    let (status, body) = send(
        &h.app,
        Request::builder().uri(cb).body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("not granted"), "{body}");
    assert!(h.store.drive_token_get("leon").await.unwrap().is_none());
}

#[tokio::test]
async fn consent_url_carries_pkce_and_offline_access() {
    let h = harness();
    let (_, body) =
        send(&h.app, authed("POST", "/v2/drive/oauth/start", "leon")).await;
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    let auth_url = url::Url::parse(json["authUrl"].as_str().unwrap()).unwrap();
    let q: std::collections::HashMap<String, String> = auth_url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    assert_eq!(auth_url.host_str(), Some("accounts.google.com"));
    assert_eq!(q["code_challenge_method"], "S256");
    assert!(!q["code_challenge"].is_empty());
    assert_eq!(q["access_type"], "offline");
    assert_eq!(q["prompt"], "consent");
    assert_eq!(q["scope"], "https://www.googleapis.com/auth/drive.file");
    // The PKCE VERIFIER must not be in the URL (only its S256 challenge).
    assert!(!body.contains("code_verifier"));
}

#[tokio::test]
async fn revoked_at_google_answers_410_and_forgets_the_row() {
    let h = harness();
    // Plant a CONFIRMED token row directly (bypassing the dance) so the
    // handler hits the refresh path, which we script to fail with
    // invalid_grant (= the user revoked access at Google).
    let sealed = savi_cloud::crypto::seal(&key(), b"dead-refresh");
    h.store
        .drive_token_put("khalifa", sealed, None, "scope", 1)
        .await
        .unwrap();
    h.store.drive_token_confirm("khalifa").await.unwrap();
    h.google.refresh_revoked.store(true, Ordering::SeqCst);

    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/token", "khalifa")).await;
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(body.contains("reconnect"), "{body}");
    assert!(
        h.store.drive_token_get("khalifa").await.unwrap().is_none(),
        "dead row must be deleted"
    );
}

#[tokio::test]
async fn token_mint_404s_when_not_connected_and_response_is_no_store() {
    let h = harness();
    let (status, _) =
        send(&h.app, authed("GET", "/v2/drive/token", "leon")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    connect(&h, "leon").await;
    let res = h
        .app
        .clone()
        .oneshot(authed("GET", "/v2/drive/token", "leon"))
        .await
        .unwrap();
    assert_eq!(
        res.headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store"),
        "minted credentials must never be cacheable"
    );
}

#[tokio::test]
async fn disconnect_forgets_the_token_without_revoking_the_grant() {
    let h = harness();
    connect(&h, "leon").await;

    let (status, body) =
        send(&h.app, authed("DELETE", "/v2/drive", "leon")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // Our copy of the refresh token is gone …
    assert!(h.store.drive_token_get("leon").await.unwrap().is_none());
    // … but we deliberately DON'T revoke the Google grant, so a reconnect can
    // still see the user's previously-created files/vault (drive.file access is
    // grant-bound). See delete_drive for the rationale.
    assert!(
        h.google.revoked.lock().unwrap().is_empty(),
        "disconnect must not revoke the Google grant"
    );

    let (status, body) =
        send(&h.app, authed("GET", "/v2/drive/status", "leon")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("\"connected\":false"), "{body}");
}

#[tokio::test]
async fn drive_routes_require_auth_except_the_callback() {
    let h = harness();
    for (method, uri) in [
        ("POST", "/v2/drive/oauth/start"),
        ("POST", "/v2/drive/confirm"),
        ("GET", "/v2/drive/token"),
        ("GET", "/v2/drive/status"),
        ("DELETE", "/v2/drive"),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, _) = send(&h.app, req).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {uri}");
    }
}

#[tokio::test]
async fn unconfigured_deployment_answers_501() {
    let app = unconfigured_app();
    for (method, uri) in [
        ("POST", "/v2/drive/oauth/start"),
        ("POST", "/v2/drive/confirm"),
        ("GET", "/v2/drive/token"),
        ("GET", "/v2/drive/status"),
        ("DELETE", "/v2/drive"),
    ] {
        let (status, body) = send(&app, authed(method, uri, "leon")).await;
        assert_eq!(
            status,
            StatusCode::NOT_IMPLEMENTED,
            "{method} {uri}: {body}"
        );
    }
    let (status, _) = send(
        &app,
        Request::builder()
            .uri("/v2/drive/oauth/callback?state=x")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}
