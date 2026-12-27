//! The outbound Google OAuth client, behind a trait so handlers are testable
//! without a network (`FakeGoogle`). Blocking `ureq` like the JWKS fetch —
//! callers wrap in `spawn_blocking`.
//!
//! SECURITY: error paths must never log or return Google's raw response
//! bodies — they sit next to tokens. `redact()` reduces failures to the OAuth
//! error *code* only.

use serde::Deserialize;

/// Static OAuth client config (env-provided; the secret never leaves here).
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_url: String,
}

/// A successful token-endpoint response, already reduced to what we keep.
#[derive(Debug, Clone)]
pub struct GoogleTokens {
    pub access_token: String,
    /// Present on the initial code exchange (access_type=offline + prompt=
    /// consent); absent on refresh grants.
    pub refresh_token: Option<String>,
    pub expires_in_secs: i64,
    pub scope: String,
}

/// Failures the broker must distinguish. `InvalidGrant` = the refresh token is
/// dead (user revoked at Google) → callers delete the row and answer 410.
#[derive(Debug, thiserror::Error)]
pub enum GoogleError {
    #[error("google rejected the grant (invalid_grant)")]
    InvalidGrant,
    /// Any other failure, reduced to the OAuth error code (never the body).
    #[error("google oauth error: {0}")]
    Other(String),
}

pub trait GoogleAuth: Send + Sync {
    /// Exchange an authorization code (+ PKCE verifier) for tokens.
    fn exchange_code(
        &self,
        cfg: &OAuthClient,
        code: &str,
        pkce_verifier: &str,
    ) -> Result<GoogleTokens, GoogleError>;

    /// Mint a fresh access token from a refresh token.
    fn refresh(
        &self,
        cfg: &OAuthClient,
        refresh_token: &str,
    ) -> Result<GoogleTokens, GoogleError>;

    /// Revoke a refresh token (kills all derived access tokens server-side).
    fn revoke(&self, token: &str) -> Result<(), GoogleError>;

    /// The email of the Google account an access token belongs to, via the
    /// Drive `about` endpoint (works under the bare drive.file scope; no
    /// openid needed). Shown to the user at link-confirmation time, so a
    /// foreign account is visible before anything uploads.
    fn user_email(
        &self,
        access_token: &str,
    ) -> Result<Option<String>, GoogleError>;
}

// ── Real implementation ─────────────────────────────────────────────────────

const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const ABOUT_URL: &str =
    "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)";

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
    #[serde(default)]
    scope: String,
}

/// The error shape Google's token endpoint returns on 4xx.
#[derive(Deserialize)]
struct ErrorResponse {
    #[serde(default)]
    error: String,
}

pub struct UreqGoogle;

impl UreqGoogle {
    fn token_request(
        &self,
        form: &[(&str, &str)],
    ) -> Result<GoogleTokens, GoogleError> {
        match ureq::post(TOKEN_URL).send_form(form) {
            Ok(res) => {
                let tokens: TokenResponse = res.into_json().map_err(|_| {
                    GoogleError::Other("unparseable token response".into())
                })?;
                Ok(GoogleTokens {
                    access_token: tokens.access_token,
                    refresh_token: tokens.refresh_token,
                    expires_in_secs: tokens.expires_in,
                    scope: tokens.scope,
                })
            }
            Err(e) => Err(redact(e)),
        }
    }
}

impl GoogleAuth for UreqGoogle {
    fn exchange_code(
        &self,
        cfg: &OAuthClient,
        code: &str,
        pkce_verifier: &str,
    ) -> Result<GoogleTokens, GoogleError> {
        self.token_request(&[
            ("client_id", &cfg.client_id),
            ("client_secret", &cfg.client_secret),
            ("code", code),
            ("code_verifier", pkce_verifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", &cfg.redirect_url),
        ])
    }

    fn refresh(
        &self,
        cfg: &OAuthClient,
        refresh_token: &str,
    ) -> Result<GoogleTokens, GoogleError> {
        self.token_request(&[
            ("client_id", &cfg.client_id),
            ("client_secret", &cfg.client_secret),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ])
    }

    fn revoke(&self, token: &str) -> Result<(), GoogleError> {
        ureq::post(REVOKE_URL)
            .send_form(&[("token", token)])
            .map(|_| ())
            .map_err(redact)
    }

    fn user_email(
        &self,
        access_token: &str,
    ) -> Result<Option<String>, GoogleError> {
        #[derive(Deserialize)]
        struct About {
            #[serde(default)]
            user: AboutUser,
        }
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct AboutUser {
            email_address: Option<String>,
        }
        let about: About = ureq::get(ABOUT_URL)
            .set("Authorization", &format!("Bearer {access_token}"))
            .call()
            .map_err(redact)?
            .into_json()
            .map_err(|_| {
                GoogleError::Other("unparseable about response".into())
            })?;
        Ok(about.user.email_address)
    }
}

/// Reduce a ureq failure to the OAuth error CODE only. The response body may
/// echo request parameters that sit next to secrets — never propagate it.
fn redact(e: ureq::Error) -> GoogleError {
    match e {
        ureq::Error::Status(status, res) => {
            let code = res
                .into_json::<ErrorResponse>()
                .map(|b| b.error)
                .unwrap_or_default();
            if code == "invalid_grant" {
                GoogleError::InvalidGrant
            } else if code.is_empty() {
                GoogleError::Other(format!("http {status}"))
            } else {
                GoogleError::Other(format!("http {status}: {code}"))
            }
        }
        ureq::Error::Transport(_) => {
            GoogleError::Other("transport error".into())
        }
    }
}

// ── Test double ─────────────────────────────────────────────────────────────

/// In-memory fake for handler tests: fixed tokens, scriptable refresh failure.
/// Lives in the crate (not behind #[cfg(test)]) so integration tests can use
/// it.
#[derive(Default)]
pub struct FakeGoogle {
    /// When true, `refresh` answers `InvalidGrant` (user revoked at Google).
    pub refresh_revoked: std::sync::atomic::AtomicBool,
    /// Count of `refresh` calls — proves the mint cache works.
    pub refreshes: std::sync::atomic::AtomicUsize,
    /// Tokens passed to `revoke`.
    pub revoked: std::sync::Mutex<Vec<String>>,
}

impl GoogleAuth for FakeGoogle {
    fn exchange_code(
        &self,
        _cfg: &OAuthClient,
        code: &str,
        _pkce_verifier: &str,
    ) -> Result<GoogleTokens, GoogleError> {
        if code == "bad-code" {
            return Err(GoogleError::Other("http 400: invalid_request".into()));
        }
        Ok(GoogleTokens {
            access_token: format!("access-for-{code}"),
            refresh_token: Some(format!("refresh-for-{code}")),
            expires_in_secs: 3600,
            scope: "https://www.googleapis.com/auth/drive.file".into(),
        })
    }

    fn refresh(
        &self,
        _cfg: &OAuthClient,
        refresh_token: &str,
    ) -> Result<GoogleTokens, GoogleError> {
        use std::sync::atomic::Ordering;
        self.refreshes.fetch_add(1, Ordering::SeqCst);
        if self.refresh_revoked.load(Ordering::SeqCst) {
            return Err(GoogleError::InvalidGrant);
        }
        // Derived from the refresh token WITHOUT embedding it — the test
        // suite sweeps responses for refresh-token substrings.
        let stem = refresh_token
            .strip_prefix("refresh-for-")
            .unwrap_or("planted");
        Ok(GoogleTokens {
            access_token: format!("minted-for-{stem}"),
            refresh_token: None,
            expires_in_secs: 3600,
            scope: "https://www.googleapis.com/auth/drive.file".into(),
        })
    }

    fn revoke(&self, token: &str) -> Result<(), GoogleError> {
        self.revoked.lock().unwrap().push(token.to_string());
        Ok(())
    }

    fn user_email(
        &self,
        _access_token: &str,
    ) -> Result<Option<String>, GoogleError> {
        Ok(Some("fake-user@gmail.com".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_maps_invalid_grant_and_strips_bodies() {
        let res = ureq::Response::new(400, "Bad Request", concat!(
            r#"{"error":"invalid_grant","error_description":"SECRET-ADJACENT"#,
            r#" TEXT"}"#,
        )).unwrap();
        assert!(matches!(
            redact(ureq::Error::Status(400, res)),
            GoogleError::InvalidGrant
        ));

        let res = ureq::Response::new(
            429,
            "Too Many",
            r#"{"error":"rate_limited","error_description":"SECRET"}"#,
        )
        .unwrap();
        let msg = redact(ureq::Error::Status(429, res)).to_string();
        assert!(msg.contains("rate_limited"), "{msg}");
        assert!(!msg.contains("SECRET"), "must never carry the body: {msg}");
    }
}
