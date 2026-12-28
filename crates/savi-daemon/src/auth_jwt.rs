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

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};

use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde::{Deserialize, Serialize};

/// Write the trust file atomically: to a sibling temp file, fsync, rename.
/// A crash mid-write leaves the previous file intact rather than a torn one
/// that would silently un-provision the next boot. Owner-only permissions on
/// Unix as hygiene — the contents are public keys plus a UUID.
fn persist(
    path: &Path,
    jwks: &serde_json::Value,
    owner_sub: &str,
) -> std::io::Result<()> {
    let body = serde_json::to_vec_pretty(&PersistedTrust {
        jwks: jwks.clone(),
        owner_sub: owner_sub.into(),
    })
    .map_err(std::io::Error::other)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    f.write_all(&body)?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path)
}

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

/// The on-disk form: exactly what `POST /v2/auth/trust` received, so a reload
/// is a replay of the last provisioning and goes through the same validation.
#[derive(Debug, Serialize, Deserialize)]
struct PersistedTrust {
    jwks: serde_json::Value,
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

    pub const EC_PK8: &str = concat!(
        "-----BEGIN PRIVATE KEY-----\n",
        "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgyheuOG/YQO95O7nr\n",
        "HKO/T0Hi74go+KSiQiRwTYPXSrqhRANCAAQrrjWSunyTRVt7aMLrJuKJczboCdOV\n",
        "DtZQ8Lieh2kxzXOlVXHui8x/SZsMGPoQmnmXRiokCpZU2t5G62m/pNac\n",
        "-----END PRIVATE KEY-----\n",
    );

    /// A DIFFERENT P-256 private key (its public half is NOT in the JWKS) —
    /// signs "forged" tokens that claim the trusted kid.
    pub const WRONG_EC_PK8: &str = concat!(
        "-----BEGIN PRIVATE KEY-----\n",
        "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgOi2PvZE07nvXdQGD\n",
        "0Uhc4TvWpCy61qaNesyEEU8+OIOhRANCAAT3hAxez4PWo7rGfxHLHbH8YcU4hKl7\n",
        "95/9o1N0lPRTJjOo5pdf2aWrZJguaWsHE33jEaCp6aTrJes9z+AEK4VM\n",
        "-----END PRIVATE KEY-----\n",
    );

    /// Sign an ES256 token with the given key, kid, audience, and sub.
    pub fn token_with(
        pk8_pem: &str,
        kid: &str,
        aud: &str,
        sub: &str,
    ) -> String {
        token_with_expiry(pk8_pem, kid, aud, sub, 9_999_999_999)
    }

    fn token_with_expiry(
        pk8_pem: &str,
        kid: &str,
        aud: &str,
        sub: &str,
        exp: usize,
    ) -> String {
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
            &C {
                sub: sub.into(),
                aud: aud.into(),
                exp,
            },
            &EncodingKey::from_ec_pem(pk8_pem.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    pub fn renewed_token(sub: &str) -> String {
        token_with_expiry(EC_PK8, KID, "authenticated", sub, 9_999_999_998)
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
    fn outbox_never_binds_a_session_to_a_different_credential() {
        let trust = provisioned("alice");
        assert!(trust.matches_account(&token("alice"), "alice"));
        assert!(!trust.matches_account(&token("bob"), "alice"));
        assert!(!trust.matches_account(&token("alice"), "bob"));
        assert!(!trust.matches_account("expired", "alice"));
    }

    #[test]
    fn accepts_the_owners_token() {
        assert_eq!(
            provisioned("user-1").verify_owner(&token("user-1")),
            Ok(())
        );
    }

    #[test]
    fn rejects_a_different_accounts_token() {
        // Specifically `WrongAccount`, not `Other` — the middleware turns this
        // variant into the `accountMismatch` reason the extension shows.
        let err = provisioned("user-1")
            .verify_owner(&token("user-2"))
            .unwrap_err();
        assert_eq!(err, VerifyError::WrongAccount);
    }

    #[test]
    fn rejects_everything_before_provisioning() {
        let err = TrustState::default()
            .verify_owner(&token("user-1"))
            .unwrap_err();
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
        assert!(t
            .verify_owner(&token_with(
                EC_PK8,
                KID,
                "not-authenticated",
                "user-1"
            ))
            .is_err());
        assert!(t
            .verify_owner(&token_with(
                EC_PK8,
                "rotated-away",
                "authenticated",
                "user-1"
            ))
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
        assert!(t
            .install(&serde_json::json!({ "keys": [] }), "user-2")
            .is_err());
        assert!(t
            .install(&serde_json::json!("not a jwks"), "user-2")
            .is_err());
        // Failed installs must not clobber the working trust.
        assert_eq!(t.verify_owner(&token("user-1")), Ok(()));
    }

    // ── Persistence (savi#30) ────────────────────────────────────────────

    /// The whole point: trust provisioned in one process is live in the next.
    /// A `TrustState` built over the same path verifies the owner without any
    /// `install` — the restart case an external daemon actually hits.
    #[test]
    fn persisted_trust_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".trust.json");

        let first = TrustState::persisted_at(path.clone());
        assert!(
            first.verify_owner(&token("user-1")).is_err(),
            "nothing on disk yet → unprovisioned"
        );
        assert_eq!(first.install(&jwks(), "user-1").unwrap(), 1);
        assert!(path.exists(), "install persisted");
        drop(first);

        // "Restart": a fresh state over the same file, no install call.
        let second = TrustState::persisted_at(path.clone());
        assert_eq!(second.verify_owner(&token("user-1")), Ok(()));
        assert_eq!(
            second.verify_owner(&token("user-2")).unwrap_err(),
            VerifyError::WrongAccount
        );
    }

    /// Re-provisioning (a new owner, rotated keys) overwrites the file, so a
    /// restart resumes the LATEST trust, not the first.
    #[test]
    fn reprovisioning_overwrites_the_persisted_trust() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".trust.json");
        let t = TrustState::persisted_at(path.clone());
        t.install(&jwks(), "user-1").unwrap();
        t.install(&jwks(), "user-2").unwrap();
        drop(t);
        let restarted = TrustState::persisted_at(path);
        assert!(restarted.verify_owner(&token("user-1")).is_err());
        assert_eq!(restarted.verify_owner(&token("user-2")), Ok(()));
    }

    /// A rejected install must not touch the file: what's on disk is only ever
    /// something the daemon itself accepted. Otherwise a bad provisioning
    /// call could un-provision the NEXT boot while the current one runs fine.
    #[test]
    fn failed_install_leaves_the_persisted_trust_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".trust.json");
        let t = TrustState::persisted_at(path.clone());
        t.install(&jwks(), "user-1").unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(t
            .install(&serde_json::json!({ "keys": [] }), "user-9")
            .is_err());
        assert!(t.install(&jwks(), " ").is_err());
        assert_eq!(
            std::fs::read(&path).unwrap(),
            before,
            "file unchanged by failed installs"
        );
        drop(t);
        assert_eq!(
            TrustState::persisted_at(path).verify_owner(&token("user-1")),
            Ok(())
        );
    }

    /// Absent, torn, or garbage on disk is "not provisioned yet" — never a
    /// boot failure. The app resolves it on its next provisioning as always.
    #[test]
    fn unreadable_persisted_trust_is_ignored_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        // Absent.
        let t = TrustState::persisted_at(dir.path().join("missing.json"));
        assert!(t.verify_owner(&token("user-1")).is_err());
        // Torn / garbage.
        let torn = dir.path().join("torn.json");
        std::fs::write(&torn, b"{\"jwks\": {\"keys\": [").unwrap();
        let t = TrustState::persisted_at(torn.clone());
        assert!(t.verify_owner(&token("user-1")).is_err());
        // ...and it still works as a store afterwards: install overwrites the
        // junk.
        assert_eq!(t.install(&jwks(), "user-1").unwrap(), 1);
        drop(t);
        assert_eq!(
            TrustState::persisted_at(torn).verify_owner(&token("user-1")),
            Ok(())
        );
        // Well-formed JSON but a JWKS the daemon rejects (no usable keys).
        let empty = dir.path().join("empty.json");
        std::fs::write(&empty, br#"{"jwks":{"keys":[]},"owner_sub":"user-1"}"#)
            .unwrap();
        assert!(TrustState::persisted_at(empty)
            .verify_owner(&token("user-1"))
            .is_err());
    }

    /// The default (in-memory) state writes nothing — every existing test and
    /// the ambient/test constructors keep the old behavior exactly.
    #[test]
    fn default_state_persists_nothing() {
        let t = TrustState::default();
        t.install(&jwks(), "user-1").unwrap();
        assert!(t.store.is_none());
    }
}
