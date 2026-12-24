//! Authentication. The cloud never owns login/sessions — Supabase Auth does,
//! issuing JWTs whose `sub` claim is the user id. The cloud only VERIFIES the
//! token, so the provider stays swappable. Two modes:
//!
//! - **Asymmetric (preferred):** Supabase signs with a private ECC/RSA key and
//!   publishes the matching PUBLIC keys at a JWKS URL. We fetch and verify
//!   ES256/RS256 — no signing secret on our side, so a config leak cannot forge
//!   tokens. Keys refresh in the background to follow rotation.
//! - **HS256 (legacy):** one shared secret both signs and verifies. Kept for
//!   the migration window; prefer JWKS.
//!
//! No per-machine token, no API keys in clients: a client simply forwards its
//! Supabase access token as `Authorization: Bearer <jwt>`.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde::Deserialize;

use crate::error::ApiError;
use crate::AppState;

/// How to turn a bearer token into a user id.
#[derive(Clone)]
pub enum Auth {
    /// Verify a Supabase HS256 JWT with the project's shared JWT secret
    /// (legacy). `audience` defaults to Supabase's "authenticated".
    Supabase { secret: String, audience: String },
    /// Verify a Supabase asymmetric JWT (ES256/RS256) against the project's
    /// published JWKS public keys. Preferred — no signing secret on our side.
    SupabaseJwks(Arc<JwksVerifier>),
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
            Auth::SupabaseJwks(verifier) => verifier.verify(bearer),
        }
    }
}

/// Verifies Supabase asymmetric access tokens against the project's published
/// JWKS. Holds the current public keys by `kid`; `refresh` re-fetches them so a
/// signing-key rotation is picked up without a restart.
pub struct JwksVerifier {
    jwks_url: String,
    audience: String,
    keys: RwLock<HashMap<String, (DecodingKey, Algorithm)>>,
}

impl JwksVerifier {
    pub fn new(
        jwks_url: impl Into<String>,
        audience: impl Into<String>,
    ) -> Self {
        Self {
            jwks_url: jwks_url.into(),
            audience: audience.into(),
            keys: RwLock::new(HashMap::new()),
        }
    }

    /// Fetch the JWKS and replace the in-memory key set. Call once before
    /// serving (fail-closed if it can't load) and periodically thereafter.
    pub async fn refresh(&self) -> anyhow::Result<()> {
        let url = self.jwks_url.clone();
        let body =
            tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
                Ok(ureq::get(&url).call()?.into_string()?)
            })
            .await??;
        self.install(&body)
    }

    /// Parse a JWKS document and swap in its keys. Separated from the fetch so
    /// it is unit-testable without a network.
    fn install(&self, jwks_json: &str) -> anyhow::Result<()> {
        let set: jsonwebtoken::jwk::JwkSet = serde_json::from_str(jwks_json)?;
        let mut map = HashMap::new();
        for jwk in &set.keys {
            let Some(kid) = jwk.common.key_id.clone() else {
                continue;
            };
            map.insert(kid, (DecodingKey::from_jwk(jwk)?, jwk_algorithm(jwk)?));
        }
        if map.is_empty() {
            anyhow::bail!("JWKS at {} contained no usable keys", self.jwks_url);
        }
        *self.keys.write().unwrap() = map;
        Ok(())
    }

    fn verify(&self, bearer: &str) -> Result<String, String> {
        let header = decode_header(bearer)
            .map_err(|e| format!("bad token header: {e}"))?;
        let kid = header.kid.ok_or_else(|| "token has no 'kid'".to_string())?;
        let keys = self.keys.read().unwrap();
        let (key, alg) = keys
            .get(&kid)
            .ok_or_else(|| format!("no signing key for kid '{kid}'"))?;
        // Pin the algorithm to the KEY's declared alg, never the attacker-
        // controlled token header — this is what defeats alg-confusion attacks.
        let mut validation = Validation::new(*alg);
        validation.set_audience(&[&self.audience]);
        let data = decode::<Claims>(bearer, key, &validation)
            .map_err(|e| format!("invalid token: {e}"))?;
        Ok(data.claims.sub)
    }
}

/// The JOSE algorithm a JWK verifies with, derived from the KEY (not the
/// token). Supabase signs with EC P-256 → ES256.
fn jwk_algorithm(jwk: &jsonwebtoken::jwk::Jwk) -> anyhow::Result<Algorithm> {
    use jsonwebtoken::jwk::{AlgorithmParameters, EllipticCurve, KeyAlgorithm};
    if let Some(alg) = jwk.common.key_algorithm {
        return match alg {
            KeyAlgorithm::ES256 => Ok(Algorithm::ES256),
            KeyAlgorithm::ES384 => Ok(Algorithm::ES384),
            KeyAlgorithm::RS256 => Ok(Algorithm::RS256),
            KeyAlgorithm::RS384 => Ok(Algorithm::RS384),
            KeyAlgorithm::RS512 => Ok(Algorithm::RS512),
            other => anyhow::bail!("unsupported JWK algorithm: {other:?}"),
        };
    }
    match &jwk.algorithm {
        AlgorithmParameters::EllipticCurve(ec) => match &ec.curve {
            EllipticCurve::P256 => Ok(Algorithm::ES256),
            EllipticCurve::P384 => Ok(Algorithm::ES384),
            other => anyhow::bail!("unsupported EC curve: {other:?}"),
        },
        AlgorithmParameters::RSA(_) => Ok(Algorithm::RS256),
        other => anyhow::bail!("unsupported JWK key type: {other:?}"),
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
            .ok_or_else(|| {
                ApiError::unauthorized("missing Authorization header")
            })?;
        let bearer = header.strip_prefix("Bearer ").ok_or_else(|| {
            ApiError::unauthorized("expected 'Bearer <token>'")
        })?;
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

        let auth = Auth::Supabase {
            secret: secret.into(),
            audience: "authenticated".into(),
        };
        assert_eq!(auth.verify(&token).unwrap(), "user-123");
        // Wrong secret is rejected.
        let bad = Auth::Supabase {
            secret: "nope".into(),
            audience: "authenticated".into(),
        };
        assert!(bad.verify(&token).is_err());
    }

    // A throwaway P-256 keypair (NOT a Supabase key — generated only for this
    // test): the JWKS holds the public half, the PKCS#8 PEM signs the token.
    const TEST_JWKS: &str = concat!(
        r#"{"keys":[{"kty":"EC","crv":"P-256","x":"7SqErdA8aAF3ZJjLbUj5FQhBV"#,
        r#"5M_sRmtthGe9LRyzTI","y":"GVyTkwFDc1o0yhdN3ulIl08qjQD9JEjbv07PfP3z"#,
        r#"0es","alg":"ES256","use":"sig","kid":"test-key-1"}]}"#,
    );
    const TEST_EC_PK8: &str = concat!(
        "-----BEGIN PRIVATE KEY-----\n",
        "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgDO/oeGwTZRSyxTLk\n",
        "zaHeyt1+MijIlSvgKhvWJS34WKKhRANCAATtKoSt0DxoAXdkmMttSPkVCEFXkz+x\n",
        "Ga22EZ70tHLNMhlck5MBQ3NaNMoXTd7pSJdPKo0A/SRI279Oz3z989Hr\n",
        "-----END PRIVATE KEY-----\n",
    );

    fn es256_token(kid: &str, aud: &str, sub: &str) -> String {
        use jsonwebtoken::{encode, EncodingKey, Header};
        #[derive(serde::Serialize)]
        struct C {
            sub: String,
            aud: String,
            exp: usize,
        }
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(kid.into());
        encode(
            &header,
            &C {
                sub: sub.into(),
                aud: aud.into(),
                exp: 9_999_999_999,
            },
            &EncodingKey::from_ec_pem(TEST_EC_PK8.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    fn jwks_verifier() -> JwksVerifier {
        let v = JwksVerifier::new("https://example.test/jwks", "authenticated");
        v.install(TEST_JWKS).unwrap();
        v
    }

    #[test]
    fn jwks_verifies_a_real_es256_token() {
        let v = jwks_verifier();
        let token = es256_token("test-key-1", "authenticated", "user-xyz");
        assert_eq!(v.verify(&token).unwrap(), "user-xyz");
        // And through the Auth enum, the production path.
        let auth = Auth::SupabaseJwks(Arc::new(jwks_verifier()));
        assert_eq!(auth.verify(&token).unwrap(), "user-xyz");
    }

    #[test]
    fn jwks_rejects_wrong_audience() {
        let token = es256_token("test-key-1", "some-other-aud", "user-xyz");
        assert!(jwks_verifier().verify(&token).is_err());
    }

    #[test]
    fn jwks_rejects_unknown_kid() {
        // A token signed for a kid not in the JWKS (e.g. rotated away).
        let token = es256_token("rotated-away", "authenticated", "user-xyz");
        let err = jwks_verifier().verify(&token).unwrap_err();
        assert!(err.contains("kid") || err.contains("signing key"), "{err}");
    }

    #[test]
    fn jwks_rejects_token_without_kid() {
        use jsonwebtoken::{encode, EncodingKey, Header};
        #[derive(serde::Serialize)]
        struct C {
            sub: String,
            aud: String,
            exp: usize,
        }
        // An HS256 token has no `kid` → rejected before any signature check.
        let token = encode(
            &Header::new(Algorithm::HS256),
            &C {
                sub: "x".into(),
                aud: "authenticated".into(),
                exp: 9_999_999_999,
            },
            &EncodingKey::from_secret(b"whatever"),
        )
        .unwrap();
        assert!(jwks_verifier().verify(&token).unwrap_err().contains("kid"));
    }
}
