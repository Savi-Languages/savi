//! Additional finalized libraries are read-only sources. Never share capture
//! managers, outboxes, trust files, or take-store mutation between running
//! daemons.
use std::path::{Path, PathBuf};
pub fn roots(primary: &Path) -> Vec<PathBuf> {
    let mut roots = vec![primary.to_path_buf()];
    let mut seen = std::collections::HashSet::from([primary
        .canonicalize()
        .unwrap_or_else(|_| primary.to_path_buf())]);
    if let Ok(raw) = std::fs::read(primary.join(".library-sources.json")) {
        if let Ok(extra) = serde_json::from_slice::<Vec<PathBuf>>(&raw) {
            for root in extra.into_iter().take(8) {
                if root.is_absolute()
                    && root.is_dir()
                    && seen.insert(
                        root.canonicalize().unwrap_or_else(|_| root.clone()),
                    )
                {
                    roots.push(root);
                }
            }
        }
    }
    roots
}
/// Select the audio and sidecar as a pair; never mix timestamps from one
/// recording with the audio from another. The writable local copy wins.
pub fn root_for(primary: &Path, id: &str) -> PathBuf {
    if !super::valid_id(id) {
        return primary.to_path_buf();
    }
    roots(primary)
        .into_iter()
        .find(|root| {
            root.join(format!("{id}.sidecar.json")).is_file()
                && root.join(format!("{id}.m4a")).is_file()
        })
        .unwrap_or_else(|| primary.to_path_buf())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shares_only_complete_pairs_without_recursing_or_recovering_captures() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        std::fs::write(
            a.path().join(".library-sources.json"),
            serde_json::to_vec(&vec![b.path()]).unwrap(),
        )
        .unwrap();
        std::fs::write(
            b.path().join(".library-sources.json"),
            serde_json::to_vec(&vec![a.path()]).unwrap(),
        )
        .unwrap();
        std::fs::write(
            a.path().join("episode.sidecar.json"),
            "local incomplete",
        )
        .unwrap();
        std::fs::write(b.path().join("episode.sidecar.json"), "other sidecar")
            .unwrap();
        std::fs::write(b.path().join("episode.m4a"), "other audio").unwrap();
        assert_eq!(root_for(a.path(), "episode"), b.path());
        assert_eq!(roots(a.path()).len(), 2);
        assert!(!a.path().join(".capture").exists());
        std::fs::write(a.path().join("episode.m4a"), "local audio").unwrap();
        assert_eq!(root_for(a.path(), "episode"), a.path());
        assert_eq!(root_for(a.path(), "../episode"), a.path());
    }
}
