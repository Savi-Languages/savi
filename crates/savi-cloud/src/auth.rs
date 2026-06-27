//! Authentication. The cloud never owns login/sessions — Supabase Auth does,
//! issuing HS256 JWTs whose `sub` claim is the user id. The cloud only
//! VERIFIES the token (a few lines), so the provider stays swappable.
//!
//! No per-machine token, no API keys in clients: a client simply forwards its
//! Supabase access token as `Authorization: Bearer <jwt>`.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use jsonwebtoken::{decode, Algorithm, DecodingKey, Validation};
use serde::Deserialize;

use crate::error::ApiError;
use crate::AppState;

/// How to turn a bearer token into a user id.
#[derive(Clone)]
pub enum Auth {
    /// Verify a Supabase HS256 JWT with the project's JWT secret; `sub` is the
    /// user id. `audience` defaults to Supabase's "authenticated".
    Supabase { secret: String, audience: String },
    /// Dev / tests only: trust a `dev:<user-id>` token verbatim. NEVER enable
    /// in production — it is the absence of authentication.
    Dev,
}

#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
}

impl Auth {
    pub fn verify(&self, bearer: &str) -> Result<String, String> {
        match self {
            Auth::Dev => bearer
                .strip_prefix("dev:")
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or_else(|| "dev token must be 'dev:<user-id>'".to_string()),
            Auth::Supabase { secret, audience } => {
                let mut validation = Validation::new(Algorithm::HS256);
                validation.set_audience(&[audience]);
                let data = decode::<Claims>(
                    bearer,
                    &DecodingKey::from_secret(secret.as_bytes()),
                    &validation,
                )
                .map_err(|e| format!("invalid token: {e}"))?;
                Ok(data.claims.sub)
            }
        }
    }
}

/// The authenticated user id, extracted from the verified bearer token.
pub struct AuthUser(pub String);

impl FromRequestParts<Arc<AppState>> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        let header = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .ok_or_else(|| ApiError::unauthorized("missing Authorization header"))?;
        let bearer = header
            .strip_prefix("Bearer ")
            .ok_or_else(|| ApiError::unauthorized("expected 'Bearer <token>'"))?;
        let user = state.auth.verify(bearer).map_err(ApiError::unauthorized)?;
        Ok(AuthUser(user))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_auth_extracts_the_user_id() {
        assert_eq!(Auth::Dev.verify("dev:leon").unwrap(), "leon");
        assert!(Auth::Dev.verify("leon").is_err());
        assert!(Auth::Dev.verify("dev:").is_err());
    }

    #[test]
    fn supabase_auth_round_trips_a_signed_token() {
        use jsonwebtoken::{encode, EncodingKey, Header};
        #[derive(serde::Serialize)]
        struct C {
            sub: String,
            aud: String,
            exp: usize,
        }
        let secret = "test-secret";
        let claims = C {
            sub: "user-123".into(),
            aud: "authenticated".into(),
            exp: 9_999_999_999,
        };
        let token = encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(secret.as_bytes()),
        )
        .unwrap();

        let auth = Auth::Supabase { secret: secret.into(), audience: "authenticated".into() };
        assert_eq!(auth.verify(&token).unwrap(), "user-123");
        // Wrong secret is rejected.
        let bad = Auth::Supabase { secret: "nope".into(), audience: "authenticated".into() };
        assert!(bad.verify(&token).is_err());
    }
}
