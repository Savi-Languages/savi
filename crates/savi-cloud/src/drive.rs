//! The Google Drive token broker (audio sync).
//!
//! The cloud's ONLY Drive role: run the OAuth dance for the user's own Drive,
//! keep the refresh token sealed at rest, and mint short-lived access tokens
//! for signed-in clients. Audio bytes never pass through here — clients talk
//! to googleapis.com directly.
//!
//! SECURITY INVARIANTS (docs/cloud-api/*drive*.md; tests/drive.rs):
//! - The refresh token NEVER leaves this module in any response — there is no
//!   read-back route, and `GET /v2/drive/token` returns access tokens only.
//! - No token or code is ever logged or echoed. The callback's query string
//!   contains the single-use authorization code: if a TraceLayer is ever
//!   added to the router, it MUST exclude `/v2/drive/oauth/callback`'s query.
//! - Tokens never ride URLs we construct; the mint response is a JSON body
//!   with `Cache-Control: no-store`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::auth::AuthUser;
use crate::crypto::{self, TokenKey};
use crate::error::{ApiError, ApiResult};
use crate::google::{GoogleAuth, GoogleError, OAuthClient};
use crate::store::OAUTH_STATE_TTL_MS;
use crate::AppState;

pub const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const CONSENT_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
/// Mint-cache entries are considered dead this long before actual expiry, so a
/// client never receives a token about to lapse mid-upload.
const EXPIRY_SLACK_MS: i64 = 5 * 60 * 1000;

/// Everything the broker needs, present only when the env is configured
/// (`AppState.drive = None` → all routes answer 501).
pub struct DriveState {
    pub cfg: OAuthClient,
    pub key: TokenKey,
    pub google: Arc<dyn GoogleAuth>,
    /// user_id → freshest minted access token; in-memory only, dies with the
    /// process. Never persisted anywhere.
    mint_cache: Mutex<HashMap<String, CachedToken>>,
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires_at_ms: i64,
}

impl DriveState {
    pub fn new(cfg: OAuthClient, key: TokenKey, google: Arc<dyn GoogleAuth>) -> Self {
        Self { cfg, key, google, mint_cache: Mutex::new(HashMap::new()) }
    }

    fn cached(&self, user: &str, now_ms: i64) -> Option<CachedToken> {
        let cache = self.mint_cache.lock().unwrap();
        cache.get(user).filter(|t| t.expires_at_ms - EXPIRY_SLACK_MS > now_ms).cloned()
    }

    fn cache_put(&self, user: &str, token: CachedToken) {
        self.mint_cache.lock().unwrap().insert(user.to_string(), token);
    }

    fn cache_drop(&self, user: &str) {
        self.mint_cache.lock().unwrap().remove(user);
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

/// The `Option<DriveState>` gate every handler starts with.
fn configured(state: &AppState) -> Result<&Arc<DriveState>, ApiError> {
    state.drive.as_ref().ok_or_else(|| {
        ApiError::new(StatusCode::NOT_IMPLEMENTED, "drive sync not configured on this deployment")
    })
}

fn random_urlsafe(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

// ── POST /v2/drive/oauth/start ──────────────────────────────────────────────

/// Begin the dance: mint a single-use `state` nonce bound to the caller and a
/// PKCE verifier (which never leaves the cloud), and hand back the Google
/// consent URL for the client to open in the SYSTEM browser (Google blocks
/// embedded webviews).
pub async fn post_oauth_start(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let drive = configured(&state)?;
    let nonce = random_urlsafe(16); // 128-bit CSRF binding
    let verifier = random_urlsafe(48); // RFC 7636: 43–128 chars after encoding
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    state.store.oauth_state_put(&nonce, &user, &verifier, now_ms()).await?;

    let mut auth_url = url::Url::parse(CONSENT_URL).expect("static URL parses");
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &drive.cfg.client_id)
        .append_pair("redirect_uri", &drive.cfg.redirect_url)
        .append_pair("response_type", "code")
        .append_pair("scope", DRIVE_SCOPE)
        // offline + consent → Google issues a refresh token every time.
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("state", &nonce)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(Json(serde_json::json!({ "authUrl": auth_url.as_str() })))
}

// ── GET /v2/drive/oauth/callback ────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CallbackParams {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
}

/// Google's redirect target. UNauthenticated by nature (it's the user's
/// browser, not an API client) — the single-use `state` row IS the
/// authentication, binding this callback to the signed-in user who started
/// the dance. Renders a secret-free, script-free HTML page.
///
/// Never log or echo the query parameters: `code` is a live (if short-lived,
/// single-use, PKCE-bound) credential.
pub async fn get_oauth_callback(
    State(state): State<Arc<AppState>>,
    Query(params): Query<CallbackParams>,
) -> Response {
    let Ok(drive) = configured(&state) else {
        return page(StatusCode::NOT_IMPLEMENTED, "Drive sync is not configured", "");
    };

    // Consume the state row FIRST (single-use even on failure paths).
    let row = match &params.state {
        Some(nonce) => state.store.oauth_state_take(nonce).await.ok().flatten(),
        None => None,
    };
    let Some(row) = row else {
        return page(
            StatusCode::BAD_REQUEST,
            "This connection link is invalid or was already used",
            "Return to Savi and start the Google Drive connection again.",
        );
    };
    if now_ms() - row.created_at_ms > OAUTH_STATE_TTL_MS {
        return page(
            StatusCode::BAD_REQUEST,
            "This connection link expired",
            "Return to Savi and start the Google Drive connection again.",
        );
    }
    if params.error.is_some() {
        // e.g. access_denied — the user backed out at the consent screen.
        return page(
            StatusCode::BAD_REQUEST,
            "Google Drive access was not granted",
            "Savi received no access. You can retry from Savi's settings at any time.",
        );
    }
    let Some(code) = params.code else {
        return page(StatusCode::BAD_REQUEST, "Missing authorization code", "");
    };

    // Exchange the code (blocking ureq → spawn_blocking, like the JWKS fetch).
    let ds = drive.clone();
    let verifier = row.pkce_verifier.clone();
    let exchanged = tokio::task::spawn_blocking(move || {
        ds.google.exchange_code(&ds.cfg, &code, &verifier)
    })
    .await;
    let tokens = match exchanged {
        Ok(Ok(t)) => t,
        // GoogleError's Display is already redacted to the OAuth error code.
        Ok(Err(e)) => {
            eprintln!("drive oauth: code exchange failed: {e}");
            return page(
                StatusCode::BAD_GATEWAY,
                "Google Drive connection failed",
                "The exchange with Google did not complete. Return to Savi and try again.",
            );
        }
        Err(_) => return page(StatusCode::INTERNAL_SERVER_ERROR, "Internal error", ""),
    };
    let Some(refresh_token) = tokens.refresh_token else {
        return page(
            StatusCode::BAD_GATEWAY,
            "Google did not grant offline access",
            "Return to Savi and try again; approve all requested access.",
        );
    };

    let sealed = crypto::seal(&drive.key, refresh_token.as_bytes());
    if let Err(e) =
        state.store.drive_token_put(&row.user_id, sealed, None, &tokens.scope, now_ms()).await
    {
        eprintln!("drive oauth: storing token failed: {e}");
        return page(StatusCode::INTERNAL_SERVER_ERROR, "Internal error", "");
    }
    // Prime the mint cache with the exchange's access token — the first
    // /v2/drive/token after connecting needs no Google round-trip.
    drive.cache_put(
        &row.user_id,
        CachedToken {
            access_token: tokens.access_token,
            expires_at_ms: now_ms() + tokens.expires_in_secs * 1000,
        },
    );
    page(
        StatusCode::OK,
        "Google Drive connected",
        "You can close this tab and return to Savi.",
    )
}

/// A minimal, secret-free, script-free HTML page for the browser tab the
/// consent flow lands in. Static strings only — nothing request-derived is
/// ever interpolated, so nothing can echo a code or token.
fn page(status: StatusCode, title: &str, detail: &str) -> Response {
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">\
         <title>Savi — {title}</title>\
         <body style=\"font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:80vh;margin:0\">\
         <div style=\"text-align:center;max-width:26rem;padding:1rem\">\
         <h1 style=\"font-size:1.25rem\">{title}</h1><p style=\"color:#555\">{detail}</p></div>"
    );
    (status, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}

// ── GET /v2/drive/token ─────────────────────────────────────────────────────

/// Mint a short-lived Drive access token for the signed-in user. Cached
/// in-memory until ~5 min before expiry. Returns:
/// - `404` — not connected (no refresh token stored)
/// - `410` — the refresh token is dead (revoked at Google); the row is
///   deleted, the client should prompt a reconnect
pub async fn get_token(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Response> {
    let drive = configured(&state)?;
    let now = now_ms();
    if let Some(cached) = drive.cached(&user, now) {
        return Ok(token_response(&cached));
    }

    let Some(row) = state.store.drive_token_get(&user).await? else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "google drive is not connected"));
    };
    let refresh_token = String::from_utf8(crypto::open(&drive.key, &row.refresh_token_enc)?)
        .map_err(|_| ApiError::internal("stored token is not utf-8"))?;

    let ds = drive.clone();
    let minted =
        tokio::task::spawn_blocking(move || ds.google.refresh(&ds.cfg, &refresh_token))
            .await
            .map_err(|_| ApiError::internal("token mint task failed"))?;
    let tokens = match minted {
        Ok(t) => t,
        Err(GoogleError::InvalidGrant) => {
            // The user revoked access at Google. Drop our side entirely.
            state.store.drive_token_delete(&user).await?;
            drive.cache_drop(&user);
            return Err(ApiError::new(
                StatusCode::GONE,
                "google drive access was revoked — reconnect required",
            ));
        }
        Err(e) => return Err(ApiError::new(StatusCode::BAD_GATEWAY, e.to_string())),
    };

    let cached = CachedToken {
        access_token: tokens.access_token,
        expires_at_ms: now + tokens.expires_in_secs * 1000,
    };
    drive.cache_put(&user, cached.clone());
    Ok(token_response(&cached))
}

fn token_response(token: &CachedToken) -> Response {
    (
        // Never cache a credential anywhere between us and the JS caller.
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "accessToken": token.access_token,
            "expiresAtMs": token.expires_at_ms,
        })),
    )
        .into_response()
}

// ── GET /v2/drive/status ────────────────────────────────────────────────────

pub async fn get_status(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    configured(&state)?;
    let row = state.store.drive_token_get(&user).await?;
    Ok(Json(match row {
        Some(row) => serde_json::json!({
            "connected": true,
            "googleSub": row.google_sub,
            "updatedAtMs": row.updated_at_ms,
        }),
        None => serde_json::json!({ "connected": false }),
    }))
}

// ── DELETE /v2/drive ────────────────────────────────────────────────────────

/// Disconnect: revoke at Google (best-effort — the row is deleted regardless,
/// and revoking the refresh token kills every derived access token
/// server-side), then forget everything on our side.
pub async fn delete_drive(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let drive = configured(&state)?;
    if let Some(row) = state.store.drive_token_get(&user).await? {
        if let Ok(bytes) = crypto::open(&drive.key, &row.refresh_token_enc) {
            if let Ok(refresh_token) = String::from_utf8(bytes) {
                let ds = drive.clone();
                let _ = tokio::task::spawn_blocking(move || ds.google.revoke(&refresh_token)).await;
            }
        }
    }
    state.store.drive_token_delete(&user).await?;
    drive.cache_drop(&user);
    Ok(Json(serde_json::json!({ "ok": true })))
}
