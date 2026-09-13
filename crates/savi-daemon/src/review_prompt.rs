//! Account-scoped prompt provenance and regenerated review cards. Never stores credentials.
use std::path::{Path, PathBuf};
use serde_json::Value;

pub fn validate(prompt: &str) -> Result<(), &'static str> {
    if prompt.trim().is_empty() || prompt.len() > 60_000 { Err("Prompt must contain between 1 and 60000 bytes") } else { Ok(()) }
}

/// The caller supplies only a JWT already verified by the auth middleware.
pub fn path(root: &Path, verified_jwt: &str, episode: &str, term: &str, line: &str) -> Option<PathBuf> {
    use base64::Engine;
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(verified_jwt.split('.').nth(1)?).ok()?;
    let claims: Value = serde_json::from_slice(&claims).ok()?;
    let owner = claims.get("sub")?.as_str()?;
    if owner.is_empty() { return None; }
    let key = serde_json::to_vec(&(owner, episode, term, line)).ok()?;
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, &key);
    Some(root.join(".review-prompts").join(format!("{id}.json")))
}
pub fn load(path: &Path) -> Option<Value> { serde_json::from_slice(&std::fs::read(path).ok()?).ok() }
pub fn save(path: &Path, value: &Value) -> std::io::Result<()> {
    use std::io::Write;
    let parent = path.parent().ok_or_else(||std::io::Error::other("No cache directory"))?;
    std::fs::create_dir_all(parent)?;
    let tmp = parent.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let result = (|| { let mut file = options.open(&tmp)?; file.write_all(&serde_json::to_vec(value)?)?; file.sync_all()?; std::fs::rename(&tmp, path) })();
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn jwt(sub: &str) -> String { use base64::Engine; format!("header.{}.signature",base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::json!({"sub":sub}).to_string())) }
    #[test] fn prompt_bounds() { assert!(validate(" ").is_err()); assert!(validate(&"x".repeat(60001)).is_err()); assert!(validate("Explain this word").is_ok()); }
    #[test] fn saved_prompt_is_scoped_to_owner_and_card() {
        let dir=tempfile::tempdir().unwrap();
        let p=path(dir.path(),&jwt("a"),"ep","語","語だ").unwrap();
        let value=serde_json::json!({"prompt":"Exact prompt", "html":"answer", "promptStatus":"sent"});
        save(&p,&value).unwrap(); assert_eq!(load(&p),Some(value));
        assert_ne!(p,path(dir.path(),&jwt("b"),"ep","語","語だ").unwrap());
        assert_ne!(p,path(dir.path(),&jwt("a"),"ep","他","語だ").unwrap());
        assert!(path(dir.path(),"","ep","語","語だ").is_none());
    }
}
