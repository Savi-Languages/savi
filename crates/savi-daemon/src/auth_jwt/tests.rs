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
    assert_eq!(provisioned("user-1").verify_owner(&token("user-1")), Ok(()));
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
        .verify_owner(&token_with(EC_PK8, KID, "not-authenticated", "user-1"))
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
