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
//! same machine cannot reach the daemon. Until provisioned, JWT auth simply
//! fails closed and the LAN token remains the only credential.
//!
//! **Trust persists across restarts** (`<library>/.trust.json`). It used to be
//! in-memory only, on the theory that the daemon shares the app's process
//! lifetime and the webview re-provisions on every boot. That theory holds
//! for the embedded daemon and fails for any other: a `savi-dev` under launchd
//! on 4030 never hears from the app (whose own daemon binds 4350 because 4030
//! is taken), so every restart dropped the extension into `accountUnverified`
//! until someone re-provisioned by hand. Persisting closes that: a restart
//! resumes with the same keys and owner. Re-provisioning still happens on
//! every app boot + auth change (that's how rotated signing keys arrive), and
//! simply overwrites the file. What's on disk is public (the project JWKS) plus
//! a UUID (the owner sub) — no secret — but it's written 0600 anyway.

mod persistence;

use persistence::{persist, PersistedTrust};

use std::collections::HashMap;

use std::io::Write;

use std::path::{Path, PathBuf};

use std::sync::{Mutex, RwLock};

use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};

use serde::{Deserialize, Serialize};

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
            VerifyError::WrongAccount => {
                write!(f, "token is for a different account")
            }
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
    /// Where `install` persists to and `load` reads from. `None` (the
    /// default, and every test that doesn't opt in) keeps trust in memory
    /// only — the pre-persistence behavior.
    store: Option<PathBuf>,
}

impl TrustState {
    /// A trust state that persists to `path` and reloads from it on boot.
    /// Loading happens here: a readable, well-formed file provisions trust
    /// immediately; anything else (absent, torn, stale format) is logged and
    /// leaves the state unprovisioned — never an error, since "not provisioned
    /// yet" is a valid state the app resolves on its next boot.
    pub fn persisted_at(path: PathBuf) -> Self {
        let state = Self {
            store: Some(path.clone()),
            ..Self::default()
        };
        match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<PersistedTrust>(&bytes)
            {
                Ok(p) => match state.install_in_memory(&p.jwks, &p.owner_sub) {
                    Ok(n) => eprintln!(
                        "savi auth: restored account trust from {} ({n} \
                         key(s), \
                             owner {})",
                        path.display(),
                        p.owner_sub
                    ),
                    Err(e) => eprintln!(
                        "savi auth: ignoring {} — {e}",
                        path.display()
                    ),
                },
                Err(e) => eprintln!(
                    "savi auth: ignoring {} — unreadable: {e}",
                    path.display()
                ),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                eprintln!("savi auth: could not read {}: {e}", path.display())
            }
        }
        state
    }

    /// Install (or replace) the trusted key set and owner, and persist it if a
    /// store is configured. Returns the number of usable keys. Errors on a
    /// malformed JWKS, a JWKS with no usable keys, or an empty owner — in which
    /// case the previous trust (if any) is kept, in memory AND on disk.
    pub fn install(
        &self,
        jwks: &serde_json::Value,
        owner_sub: &str,
    ) -> Result<usize, String> {
        let n = self.install_in_memory(jwks, owner_sub)?;
        if let Some(path) = &self.store {
            // Persist AFTER the in-memory install validated the input, so the
            // file can never hold something the daemon itself would reject.
            // A persist failure is logged, not returned: the daemon IS
            // provisioned for this run — the caller's request succeeded — it
            // just won't survive a restart, and the next boot says so.
            if let Err(e) = persist(path, jwks, owner_sub.trim()) {
                eprintln!(
                    "savi auth: trust provisioned but NOT persisted to {}: {e}",
                    path.display()
                );
            }
        }
        Ok(n)
    }

    fn install_in_memory(
        &self,
        jwks: &serde_json::Value,
        owner_sub: &str,
    ) -> Result<usize, String> {
        let owner_sub = owner_sub.trim();
        if owner_sub.is_empty() {
            return Err("ownerSub is required".into());
        }
        let set: jsonwebtoken::jwk::JwkSet =
            serde_json::from_value(jwks.clone())
                .map_err(|e| format!("malformed jwks: {e}"))?;
        let mut keys = HashMap::new();
        for jwk in &set.keys {
            let Some(kid) = jwk.common.key_id.clone() else {
                continue;
            };
            let key = DecodingKey::from_jwk(jwk)
                .map_err(|e| format!("bad jwk '{kid}': {e}"))?;
            keys.insert(kid, (key, jwk_algorithm(jwk)?));
        }
        if keys.is_empty() {
            return Err("jwks contained no usable keys".into());
        }
        let n = keys.len();
        *self.inner.write().unwrap() = Some(Trust {
            keys,
            owner_sub: owner_sub.into(),
        });
        Ok(n)
    }

    /// Verify a bearer as the pinned owner's Supabase JWT: known `kid`, valid
    /// signature under that key's pinned algorithm, `aud=authenticated`,
    /// unexpired, and `sub` equal to the owner. Fails closed when nothing has
    /// been provisioned yet.
    pub fn verify_owner(&self, bearer: &str) -> Result<(), VerifyError> {
        self.verified_subject(bearer).map(drop)
    }

    pub fn matches_account(&self, bearer: &str, account: &str) -> bool {
        self.verified_subject(bearer)
            .is_ok_and(|sub| sub == account)
    }

    pub(crate) fn verified_subject(
        &self,
        bearer: &str,
    ) -> Result<String, VerifyError> {
        let other = VerifyError::Other;
        let guard = self.inner.read().unwrap();
        let trust = guard
            .as_ref()
            .ok_or_else(|| other("no account trust provisioned".into()))?;
        let header = decode_header(bearer)
            .map_err(|e| other(format!("bad token header: {e}")))?;
        let kid = header
            .kid
            .ok_or_else(|| other("token has no 'kid'".into()))?;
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
        Ok(data.claims.sub)
    }

    /// Log an `X-Savi-Account` rejection, deduplicated against the last one so
    /// the log reflects state changes rather than request volume.
    pub fn log_rejection(&self, why: &VerifyError) {
        let msg = why.to_string();
        let mut last = self.last_rejection.lock().unwrap();
        if *last != msg {
            eprintln!(
                "savi auth: X-Savi-Account rejected — {msg}. AI is off \
                 for this caller; local endpoints are unaffected."
            );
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
pub(crate) mod test_keys;

#[cfg(test)]
mod tests;
