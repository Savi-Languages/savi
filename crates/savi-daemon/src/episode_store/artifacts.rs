use super::*;

/// Remove EVERY local artifact of an episode after a confirmed cloud upload
/// (audio sync): the deliverable `.m4a` + `.sidecar.json` + `.recap.m4a`, the
/// whole take store `.episodes/<captureId>/`, and the show folder if that
/// left it empty. Returns the library-relative paths actually removed.
/// Missing pieces are skipped, not errors — the operation is idempotent.
pub fn delete_episode_artifacts(
    library_dir: &Path,
    library_id: &str,
) -> Result<Vec<String>, CaptureError> {
    let discovered = EpisodeStore::find_by_library_id(library_dir, library_id)?;
    let lock = recording_lock(
        library_dir,
        library_id,
        discovered.as_ref().map(EpisodeStore::capture_id),
    );
    let _serialized = lock.lock();
    delete_episode_artifacts_unlocked(library_dir, library_id)
}

const RESTORED_SUBTITLES_SUFFIX: &str = "subtitles.txt";

const RESTORE_REVISION_SUFFIX: &str = "restore-revision";

pub(crate) fn restored_subtitles_path(
    library_dir: &Path,
    library_id: &str,
) -> PathBuf {
    library_dir.join(format!("{library_id}.{RESTORED_SUBTITLES_SUFFIX}"))
}

pub(crate) fn restore_revision_path(
    library_dir: &Path,
    library_id: &str,
) -> PathBuf {
    library_dir.join(format!("{library_id}.{RESTORE_REVISION_SUFFIX}"))
}

pub(crate) fn delete_episode_artifacts_unlocked(
    library_dir: &Path,
    library_id: &str,
) -> Result<Vec<String>, CaptureError> {
    let mut deleted = Vec::new();
    for suffix in [
        "m4a",
        "sidecar.json",
        "recap.m4a",
        RESTORED_SUBTITLES_SUFFIX,
        RESTORE_REVISION_SUFFIX,
    ] {
        let rel = format!("{library_id}.{suffix}");
        match std::fs::remove_file(library_dir.join(&rel)) {
            Ok(()) => deleted.push(rel),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    if let Some(store) =
        EpisodeStore::find_by_library_id(library_dir, library_id)?
    {
        std::fs::remove_dir_all(&store.dir)?;
        deleted.push(format!(".episodes/{}", store.capture_id()));
    }
    // Prune `<library>/<show>/` when this was its last episode. remove_dir
    // refuses non-empty dirs, so a plain failure means "still in use" — fine.
    if let Some((show, _)) = library_id.split_once('/') {
        let _ = std::fs::remove_dir(library_dir.join(show));
    }
    Ok(deleted)
}
