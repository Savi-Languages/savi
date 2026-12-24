//! At-rest sealing for secrets the cloud holds on a user's behalf.
//!
//! AES-256-GCM with a fresh random 96-bit nonce per write; the sealed blob is
//! `nonce(12) || ciphertext || tag(16)`. The key comes from an env var
//! (Secret Manager-backed on Cloud Run) and never touches the database —
//! compromising a DB dump alone yields nothing. Key rotation = decrypt-with-old
//! / re-seal-with-new migration, or forcing users to reconnect (documented in
//! docs/database/drive_tokens.md).
//!
//! Two secrets use this, each with its OWN key so rotating one does not
//! invalidate the other: `DRIVE_TOKEN_KEY` for the Google refresh token
//! (drive_tokens), and `SAVI_KEY_SEAL_SECRET` for the user's own LLM provider
//! keys (api_keys, SV-10).
//!
//! ## Associated data
//!
//! GCM authenticates more than the ciphertext: whatever is passed as AAD must
//! be presented identically at open time or the tag check fails. The LLM-key
//! path binds `user_id|provider|key_id` so a sealed blob cannot be MOVED
//! between rows by someone holding DB write access — without it, the blob is
//! self-contained and a row swap would go unnoticed. `seal`/`open` keep the
//! empty-AAD behaviour so existing drive_tokens rows stay readable.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;

const NONCE_LEN: usize = 12;

/// The 32-byte sealing key. Deliberately opaque: no Debug/Display, no way to
/// read the bytes back out of this module.
pub struct TokenKey([u8; 32]);

impl TokenKey {
    /// Parse the env-var form: standard base64 of exactly 32 bytes.
    pub fn from_base64(s: &str) -> anyhow::Result<Self> {
        Self::from_base64_named(s, "DRIVE_TOKEN_KEY")
    }

    /// As [`Self::from_base64`], naming the env var in the error so an
    /// operator misconfiguring one of the two secrets is told which.
    pub fn from_base64_named(s: &str, var: &str) -> anyhow::Result<Self> {
        let bytes = B64
            .decode(s.trim())
            .map_err(|_| anyhow::anyhow!("{var} is not valid base64"))?;
        let arr: [u8; 32] = bytes.try_into().map_err(|_| {
            anyhow::anyhow!("{var} must decode to exactly 32 bytes")
        })?;
        Ok(Self(arr))
    }
}

/// Seal `plaintext` → `nonce || ciphertext+tag`. Fresh random nonce per call.
pub fn seal(key: &TokenKey, plaintext: &[u8]) -> Vec<u8> {
    seal_with_aad(key, plaintext, b"")
}

/// Open a sealed blob. Fails on truncation or any tamper (GCM tag mismatch).
pub fn open(key: &TokenKey, sealed: &[u8]) -> anyhow::Result<Vec<u8>> {
    open_with_aad(key, sealed, b"")
}

/// [`seal`], additionally authenticating `aad` — which is NOT stored in the
/// blob and must be reproduced exactly at open time.
pub fn seal_with_aad(key: &TokenKey, plaintext: &[u8], aad: &[u8]) -> Vec<u8> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));
    let mut nonce = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .expect("AES-GCM encryption is infallible for in-memory buffers");
    let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    out
}

/// [`open`] for a blob sealed with the same `aad`. A blob relocated to another
/// row — different user, provider or key id — fails here rather than opening.
pub fn open_with_aad(
    key: &TokenKey,
    sealed: &[u8],
    aad: &[u8],
) -> anyhow::Result<Vec<u8>> {
    if sealed.len() < NONCE_LEN + 16 {
        anyhow::bail!("sealed blob too short");
    }
    let (nonce, ct) = sealed.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));
    cipher
        .decrypt(Nonce::from_slice(nonce), Payload { msg: ct, aad })
        .map_err(|_| {
            anyhow::anyhow!(
                "failed to open sealed token (wrong key or tampered data)"
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> TokenKey {
        TokenKey::from_base64(&B64.encode([7u8; 32])).unwrap()
    }

    #[test]
    fn roundtrips() {
        let sealed = seal(&key(), b"1//refresh-token");
        assert_ne!(
            &sealed[NONCE_LEN..],
            b"1//refresh-token".as_slice(),
            "must not store plaintext"
        );
        assert_eq!(open(&key(), &sealed).unwrap(), b"1//refresh-token");
    }

    #[test]
    fn fresh_nonce_every_seal() {
        let a = seal(&key(), b"x");
        let b = seal(&key(), b"x");
        assert_ne!(a, b, "same plaintext must never seal identically");
    }

    #[test]
    fn tamper_and_wrong_key_fail() {
        let mut sealed = seal(&key(), b"secret");
        *sealed.last_mut().unwrap() ^= 1;
        assert!(open(&key(), &sealed).is_err(), "flipped tag bit must fail");

        let sealed = seal(&key(), b"secret");
        let other = TokenKey::from_base64(&B64.encode([9u8; 32])).unwrap();
        assert!(open(&other, &sealed).is_err());
        assert!(open(&key(), b"short").is_err());
    }

    #[test]
    fn key_parsing_rejects_bad_input() {
        assert!(TokenKey::from_base64("not base64!!!").is_err());
        assert!(
            TokenKey::from_base64(&B64.encode([1u8; 16])).is_err(),
            "16 bytes is not a key"
        );
    }

    #[test]
    fn from_base64_named_reports_the_var_that_is_wrong() {
        // `.err()` not `.unwrap_err()`: TokenKey has no Debug on purpose.
        let e = TokenKey::from_base64_named("nope!!!", "SAVI_KEY_SEAL_SECRET")
            .err()
            .expect("bad base64 must fail")
            .to_string();
        assert!(
            e.contains("SAVI_KEY_SEAL_SECRET"),
            "error should name the misconfigured var: {e}"
        );
    }

    #[test]
    fn aad_roundtrips_and_binds_the_row() {
        let aad = b"user-1|anthropic|key-9";
        let sealed = seal_with_aad(&key(), b"sk-ant-secret", aad);
        assert_eq!(
            open_with_aad(&key(), &sealed, aad).unwrap(),
            b"sk-ant-secret"
        );

        // The whole point: the same blob under a different row identity fails.
        assert!(
            open_with_aad(&key(), &sealed, b"user-2|anthropic|key-9").is_err(),
            "a blob moved to another user's row must not open"
        );
        assert!(
            open_with_aad(&key(), &sealed, b"user-1|openai|key-9").is_err(),
            "a blob moved to another provider must not open"
        );
        assert!(
            open(&key(), &sealed).is_err(),
            "empty AAD must not open an AAD-bound blob"
        );
    }

    #[test]
    fn empty_aad_matches_the_legacy_helpers() {
        // drive_tokens rows sealed before AAD existed must still open.
        let sealed = seal(&key(), b"legacy");
        assert_eq!(open_with_aad(&key(), &sealed, b"").unwrap(), b"legacy");
    }
}
