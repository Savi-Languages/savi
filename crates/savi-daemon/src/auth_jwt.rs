//! Account-JWT trust for the daemon — the second credential the auth
//! middleware accepts, next to the shared LAN token.
//!
//! The daemon verifies Supabase access tokens the same way the cloud does
//! (ES256/RS256 signature against the project's published JWKS public keys,
//! `aud=authenticated`, algorithm pinned per KEY — never read from the token
//! header), with one twist: **the daemon never fetches the JWKS itself**. It
//! deliberately performs no outbound I/O, so the desktop webview — which has
//! network access and the Supabase URL — fetches
//! `<supabase>/auth/v1/.well-known/jwks.json` and provisions it over localhost
//! via `POST /v2/auth/trust { jwks, ownerSub }`.
//!
//! `ownerSub` pins the machine to ONE account: a JWT is accepted only if its
//! `sub` equals the pinned owner, so a *different* valid Savi account on the
//! same machine cannot reach the daemon. Trust is held in memory only — the
//! daemon shares the app's process lifetime and the webview re-provisions on
//! every boot + login/refresh, which is also how rotated signing keys are
//! picked up (no daemon-side rotation logic). Until provisioned, JWT auth
//! simply fails closed and the LAN token remains the only credential.

use std::collections::HashMap;
use std::sync::{Mutex, RwLock};

use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde::Deserialize;

/// Why a presented account token failed owner verification. The distinction
/// exists for the UI: `WrongAccount` means a real, validly-signed Savi session
/// that simply isn't this machine's pinned owner — "sign into the same
/// account" — while everything in `Other` means the credential couldn't be
/// verified at all (expired, malformed, or trust not provisioned yet), where
/// that advice would be wrong.
#[derive(Debug, PartialEq)]
pub enum VerifyError {
    /// Validly signed and current, but `sub` is not the pinned owner.
    WrongAccount,
    /// Unverifiable: no trust provisioned, unknown `kid`, bad signature,
    /// expired, wrong audience, malformed.
    Other(String),
}

impl std::fmt::Display for VerifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VerifyError::WrongAccount => write!(f, "token is for a different account"),
            VerifyError::Other(msg) => write!(f, "{msg}"),
        }
    }
}

/// Supabase mints access tokens with this audience; anything else is not a
/// user session token (e.g. an anon or service-role key) and is rejected.
const AUDIENCE: &str = "authenticated";

#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
}

struct Trust {
    /// Verification keys by `kid`, each pinned to the algorithm the KEY
    /// declares (defeats alg-confusion — the token header is never trusted).
    keys: HashMap<String, (DecodingKey, Algorithm)>,
    owner_sub: String,
}

/// The provisioned JWKS + pinned owner. One per daemon, inside `AppState`.
#[derive(Default)]
pub struct TrustState {
    inner: RwLock<Option<Trust>>,
    /// The last rejection reason logged, so a mismatched caller retapping
    /// words yields one line per state CHANGE, not one per request. Silence
    /// was the original sin here (a wrong account produced no log at all
    /// during the 17-hour outage postmortem), but per-request spam would bury
    /// the next signal just as effectively.
    last_rejection: Mutex<String>,
}

impl TrustState {
    /// Install (or replace) the trusted key set and owner. Returns the number
    /// of usable keys. Errors on a malformed JWKS, a JWKS with no usable keys,
    /// or an empty owner — in which case the previous trust (if any) is kept.
    pub fn install(&self, jwks: &serde_json::Value, owner_sub: &str) -> Result<usize, String> {
        let owner_sub = owner_sub.trim();
        if owner_sub.is_empty() {
            return Err("ownerSub is required".into());
        }
        let set: jsonwebtoken::jwk::JwkSet =
            serde_json::from_value(jwks.clone()).map_err(|e| format!("malformed jwks: {e}"))?;
        let mut keys = HashMap::new();
        for jwk in &set.keys {
            let Some(kid) = jwk.common.key_id.clone() else { continue };
            let key = DecodingKey::from_jwk(jwk).map_err(|e| format!("bad jwk '{kid}': {e}"))?;
            keys.insert(kid, (key, jwk_algorithm(jwk)?));
        }
        if keys.is_empty() {
            return Err("jwks contained no usable keys".into());
        }
        let n = keys.len();
        *self.inner.write().unwrap() = Some(Trust { keys, owner_sub: owner_sub.into() });
        Ok(n)
    }

    /// Verify a bearer as the pinned owner's Supabase JWT: known `kid`, valid
    /// signature under that key's pinned algorithm, `aud=authenticated`,
    /// unexpired, and `sub` equal to the owner. Fails closed when nothing has
    /// been provisioned yet.
    pub fn verify_owner(&self, bearer: &str) -> Result<(), VerifyError> {
        let other = VerifyError::Other;
        let guard = self.inner.read().unwrap();
        let trust = guard.as_ref().ok_or_else(|| other("no account trust provisioned".into()))?;
        let header = decode_header(bearer).map_err(|e| other(format!("bad token header: {e}")))?;
        let kid = header.kid.ok_or_else(|| other("token has no 'kid'".into()))?;
        let (key, alg) = trust
            .keys
            .get(&kid)
            .ok_or_else(|| other(format!("no signing key for kid '{kid}'")))?;
        let mut validation = Validation::new(*alg);
        validation.set_audience(&[AUDIENCE]);
        let data = decode::<Claims>(bearer, key, &validation)
            .map_err(|e| other(format!("invalid token: {e}")))?;
        if data.claims.sub != trust.owner_sub {
            return Err(VerifyError::WrongAccount);
        }
        Ok(())
    }

    /// Log an `X-Savi-Account` rejection, deduplicated against the last one so
    /// the log reflects state changes rather than request volume.
    pub fn log_rejection(&self, why: &VerifyError) {
        let msg = why.to_string();
        let mut last = self.last_rejection.lock().unwrap();
        if *last != msg {
            eprintln!("savi auth: X-Savi-Account rejected — {msg}. AI is off for this caller; local endpoints are unaffected.");
            *last = msg;
        }
    }

    /// A caller's account credential verifies again after rejections — close
    /// the loop in the log, and re-arm the dedup for the next incident.
    pub fn log_recovered(&self) {
        let mut last = self.last_rejection.lock().unwrap();
        if !last.is_empty() {
            eprintln!("savi auth: X-Savi-Account verifies again");
            last.clear();
        }
    }
}

/// The JOSE algorithm a JWK verifies with, derived from the KEY (not the
/// token). Supabase signs with EC P-256 → ES256.
fn jwk_algorithm(jwk: &jsonwebtoken::jwk::Jwk) -> Result<Algorithm, String> {
    use jsonwebtoken::jwk::{AlgorithmParameters, EllipticCurve, KeyAlgorithm};
    if let Some(alg) = jwk.common.key_algorithm {
        return match alg {
            KeyAlgorithm::ES256 => Ok(Algorithm::ES256),
            KeyAlgorithm::ES384 => Ok(Algorithm::ES384),
            KeyAlgorithm::RS256 => Ok(Algorithm::RS256),
            KeyAlgorithm::RS384 => Ok(Algorithm::RS384),
            KeyAlgorithm::RS512 => Ok(Algorithm::RS512),
            other => Err(format!("unsupported JWK algorithm: {other:?}")),
        };
    }
    match &jwk.algorithm {
        AlgorithmParameters::EllipticCurve(ec) => match &ec.curve {
            EllipticCurve::P256 => Ok(Algorithm::ES256),
            EllipticCurve::P384 => Ok(Algorithm::ES384),
            other => Err(format!("unsupported EC curve: {other:?}")),
        },
        AlgorithmParameters::RSA(_) => Ok(Algorithm::RS256),
        other => Err(format!("unsupported JWK key type: {other:?}")),
    }
}

#[cfg(test)]
pub(crate) mod test_keys {
    //! A throwaway P-256 keypair generated with openssl FOR TESTS ONLY (not a
    //! Supabase key): the JWKS carries the public half, the PKCS#8 PEM signs.

    pub const KID: &str = "daemon-test-key";

    pub fn jwks() -> serde_json::Value {
        serde_json::json!({
            "keys": [{
                "kty": "EC", "crv": "P-256",
                "x": "K641krp8k0Vbe2jC6ybiiXM26AnTlQ7WUPC4nodpMc0",
                "y": "c6VVce6LzH9JmwwY-hCaeZdGKiQKllTa3kbrab-k1pw",
                "alg": "ES256", "use": "sig", "kid": KID
            }]
        })
    }

    pub const EC_PK8: &str = "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgyheuOG/YQO95O7nr\nHKO/T0Hi74go+KSiQiRwTYPXSrqhRANCAAQrrjWSunyTRVt7aMLrJuKJczboCdOV\nDtZQ8Lieh2kxzXOlVXHui8x/SZsMGPoQmnmXRiokCpZU2t5G62m/pNac\n-----END PRIVATE KEY-----\n";

    /// A DIFFERENT P-256 private key (its public half is NOT in the JWKS) —
    /// signs "forged" tokens that claim the trusted kid.
    pub const WRONG_EC_PK8: &str = "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgOi2PvZE07nvXdQGD\n0Uhc4TvWpCy61qaNesyEEU8+OIOhRANCAAT3hAxez4PWo7rGfxHLHbH8YcU4hKl7\n95/9o1N0lPRTJjOo5pdf2aWrZJguaWsHE33jEaCp6aTrJes9z+AEK4VM\n-----END PRIVATE KEY-----\n";

    /// Sign an ES256 token with the given key, kid, audience, and sub.
    pub fn token_with(pk8_pem: &str, kid: &str, aud: &str, sub: &str) -> String {
        use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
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
            &C { sub: sub.into(), aud: aud.into(), exp: 9_999_999_999 },
            &EncodingKey::from_ec_pem(pk8_pem.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    /// The common case: a well-formed token under the trusted test key.
    pub fn token(sub: &str) -> String {
        token_with(EC_PK8, KID, "authenticated", sub)
    }
}

#[cfg(test)]
mod tests {
    use super::test_keys::*;
    use super::*;

    fn provisioned(owner: &str) -> TrustState {
        let t = TrustState::default();
        assert_eq!(t.install(&jwks(), owner).unwrap(), 1);
        t
    }

    #[test]
    fn accepts_the_owners_token() {
        assert_eq!(provisioned("user-1").verify_owner(&token("user-1")), Ok(()));
    }

    #[test]
    fn rejects_a_different_accounts_token() {
        // Specifically `WrongAccount`, not `Other` — the middleware turns this
        // variant into the `accountMismatch` reason the extension shows.
        let err = provisioned("user-1").verify_owner(&token("user-2")).unwrap_err();
        assert_eq!(err, VerifyError::WrongAccount);
    }

    #[test]
    fn rejects_everything_before_provisioning() {
        let err = TrustState::default().verify_owner(&token("user-1")).unwrap_err();
        assert!(err.to_string().contains("no account trust"), "{err}");
        assert_ne!(err, VerifyError::WrongAccount);
    }

    #[test]
    fn rejects_a_forged_signature() {
        // Signed by a key whose public half is NOT in the JWKS, claiming the
        // trusted kid — signature verification must fail. And it must NOT read
        // as a wrong account: a forgery earns no "sign into the same account"
        // advice.
        let forged = token_with(WRONG_EC_PK8, KID, "authenticated", "user-1");
        let err = provisioned("user-1").verify_owner(&forged).unwrap_err();
        assert!(err.to_string().contains("invalid token"), "{err}");
        assert_ne!(err, VerifyError::WrongAccount);
    }

    #[test]
    fn rejects_wrong_audience_and_unknown_kid() {
        let t = provisioned("user-1");
        assert!(t.verify_owner(&token_with(EC_PK8, KID, "not-authenticated", "user-1")).is_err());
        assert!(t
            .verify_owner(&token_with(EC_PK8, "rotated-away", "authenticated", "user-1"))
            .unwrap_err()
            .to_string()
            .contains("kid"));
    }

    #[test]
    fn reprovisioning_replaces_the_owner() {
        let t = provisioned("user-1");
        t.install(&jwks(), "user-2").unwrap();
        assert!(t.verify_owner(&token("user-1")).is_err());
        assert_eq!(t.verify_owner(&token("user-2")), Ok(()));
    }

    #[test]
    fn install_rejects_bad_input_and_keeps_prior_trust() {
        let t = provisioned("user-1");
        assert!(t.install(&jwks(), " ").is_err());
        assert!(t.install(&serde_json::json!({ "keys": [] }), "user-2").is_err());
        assert!(t.install(&serde_json::json!("not a jwks"), "user-2").is_err());
        // Failed installs must not clobber the working trust.
        assert_eq!(t.verify_owner(&token("user-1")), Ok(()));
    }
}
