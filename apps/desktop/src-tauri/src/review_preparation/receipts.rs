use super::*;

pub(super) fn retry_delay(attempts: u32) -> u64 {
    30u64
        .saturating_mul(1u64 << attempts.saturating_sub(1).min(7))
        .min(3600)
}

pub(super) fn fingerprint(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}

pub(super) fn receipt_matches(
    receipts: &HashMap<String, String>,
    key: &str,
    summary: &Value,
) -> bool {
    receipts
        .get(key)
        .is_some_and(|saved| saved == &fingerprint(summary))
}

// This is a cache namespace only. Every cloud request is still authenticated by
// the server. Rotating an access token must not re-upload the entire library.
pub(super) fn account_namespace(token: &str) -> Option<String> {
    let body = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(token.split('.').nth(1)?)
        .ok()?;
    let claims: Value = serde_json::from_slice(&body).ok()?;
    Some(format!(
        "{}:{}",
        claims["iss"].as_str()?,
        claims["sub"].as_str()?
    ))
}

pub(super) fn persist_revisions<T: serde::Serialize>(
    path: &std::path::Path,
    revisions: &T,
) -> std::io::Result<()> {
    use std::io::Write;
    let temporary = path.with_extension("tmp");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(&temporary)?;
    file.write_all(&serde_json::to_vec(revisions)?)?;
    file.sync_all()?;
    std::fs::rename(temporary, path)
}
