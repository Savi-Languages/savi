use super::*;

/// Write the trust file atomically: to a sibling temp file, fsync, rename.
/// A crash mid-write leaves the previous file intact rather than a torn one
/// that would silently un-provision the next boot. Owner-only permissions on
/// Unix as hygiene — the contents are public keys plus a UUID.
pub(super) fn persist(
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

/// The on-disk form: exactly what `POST /v2/auth/trust` received, so a reload
/// is a replay of the last provisioning and goes through the same validation.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct PersistedTrust {
    pub(super) jwks: serde_json::Value,
    pub(super) owner_sub: String,
}
