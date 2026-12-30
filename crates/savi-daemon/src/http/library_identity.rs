use super::*;

/// Episode ids are library-relative paths used as file stems. A valid id is
/// either a flat single component (`ep1` — ingest/legacy) or a one-level
/// subpath (`Show/Ep` — the per-show capture layout). Each component must be
/// non-empty, not `.`/`..`, free of backslashes, and not start with a dot;
/// at most one `/` is allowed (no `a/b/c`, no `/x`, no `x/`). This is the
/// traversal guard for every `library_dir.join(id)` path build.
pub(super) fn valid_id(id: &str) -> bool {
    if id.is_empty() || id.contains('\\') {
        return false;
    }
    let components: Vec<&str> = id.split('/').collect();
    if components.is_empty() || components.len() > 2 {
        return false;
    }
    components.iter().all(|c| {
        !c.is_empty() && *c != "." && *c != ".." && !c.starts_with('.')
    })
}

/// Read the episode's FULL transcript — every subtitle line, not just the
/// watched/captured ones. The capture stored the whole track at
/// `.episodes/<captureId>/subtitles.<fmt>` when recording started (the player
/// loads the entire subtitle file up front, before the episode is watched), so
/// it's available even mid-episode. Returns the cue texts in order, or `None`
/// when no capture exists for this episode.
pub(super) fn episode_transcript(
    library_dir: &std::path::Path,
    episode_id: &str,
) -> Option<Vec<String>> {
    let capture_id = capture::safe(episode_id);
    let content = episode_store::EpisodeStore::open(library_dir, &capture_id)
        .ok()
        .flatten()
        .and_then(|store| std::fs::read_to_string(store.subtitles_path()).ok())
        .or_else(|| {
            let dir = library_dir.join(".episodes").join(capture_id);
            ["srt", "vtt", "ass"].iter().find_map(|ext| {
                std::fs::read_to_string(dir.join(format!("subtitles.{ext}")))
                    .ok()
            })
        })?;
    let lines: Vec<String> = crate::condense::parse_subtitles(&content)
        .ok()?
        .into_iter()
        .map(|l| l.text)
        .filter(|t| !t.trim().is_empty())
        .collect();
    (!lines.is_empty()).then_some(lines)
}

/// Translate the extension's platform episode id (`netflix:<videoId>`) into the
/// deliverable's library path (`<show>/<ep>`) by reading the capture's
/// `episode.json`. Falls back to the raw id (flat / legacy / not-yet-captured).
pub(super) fn resolve_library_id(
    library_dir: &std::path::Path,
    episode_id: &str,
) -> String {
    let capture_id = capture::safe(episode_id);
    let meta = library_dir
        .join(".episodes")
        .join(&capture_id)
        .join("episode.json");
    if let Ok(raw) = std::fs::read_to_string(&meta) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(lib) = v
                .get("libraryId")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                return lib.to_string();
            }
        }
    }
    episode_id.to_string()
}

/// A short hex hash for a media-filename discriminator when a line isn't in the
/// sidecar (no line index to key on).
pub(super) fn short_hash(s: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    format!("{:x}", h.finish())
}
