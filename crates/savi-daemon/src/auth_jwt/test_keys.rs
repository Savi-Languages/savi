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
pub fn token_with(pk8_pem: &str, kid: &str, aud: &str, sub: &str) -> String {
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
