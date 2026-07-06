//! At-rest sealing for the Google refresh token (drive_tokens table).
//!
//! AES-256-GCM with a fresh random 96-bit nonce per write; the sealed blob is
//! `nonce(12) || ciphertext || tag(16)`. The key comes from the
//! `DRIVE_TOKEN_KEY` env var (Secret Manager-backed on Cloud Run) and never
//! touches the database — compromising a DB dump alone yields nothing.
//! Key rotation = decrypt-with-old / re-seal-with-new migration, or forcing
//! users to reconnect (documented in docs/database/drive_tokens.md).

use aes_gcm::aead::{Aead, KeyInit};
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
        let bytes = B64.decode(s.trim()).map_err(|_| anyhow::anyhow!("DRIVE_TOKEN_KEY is not valid base64"))?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| anyhow::anyhow!("DRIVE_TOKEN_KEY must decode to exactly 32 bytes"))?;
        Ok(Self(arr))
    }
}

/// Seal `plaintext` → `nonce || ciphertext+tag`. Fresh random nonce per call.
pub fn seal(key: &TokenKey, plaintext: &[u8]) -> Vec<u8> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));
    let mut nonce = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .expect("AES-GCM encryption is infallible for in-memory buffers");
    let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    out
}

/// Open a sealed blob. Fails on truncation or any tamper (GCM tag mismatch).
pub fn open(key: &TokenKey, sealed: &[u8]) -> anyhow::Result<Vec<u8>> {
    if sealed.len() < NONCE_LEN + 16 {
        anyhow::bail!("sealed blob too short");
    }
    let (nonce, ct) = sealed.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key.0));
    cipher
        .decrypt(Nonce::from_slice(nonce), ct)
        .map_err(|_| anyhow::anyhow!("failed to open sealed token (wrong key or tampered data)"))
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
        assert_ne!(&sealed[NONCE_LEN..], b"1//refresh-token".as_slice(), "must not store plaintext");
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
        assert!(TokenKey::from_base64(&B64.encode([1u8; 16])).is_err(), "16 bytes is not a key");
    }
}
