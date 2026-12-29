use super::*;

/// Assign a collision-safe deliverable path `<safeShow>/<safeEpisode>`. If a
/// DIFFERENT store already claims it, suffix the episode with ` (n)` so two
/// distinct episodes that sanitize to the same name never share one file.
pub(super) fn assign_library_id(
    library_dir: &Path,
    capture_id: &str,
    show: Option<&str>,
    title: Option<&str>,
) -> Result<String, CaptureError> {
    let safe_show = show
        .and_then(sanitize)
        .unwrap_or_else(|| "Unknown Show".to_string());
    let safe_episode = title
        .and_then(sanitize)
        .unwrap_or_else(|| capture_id.to_string());

    let mut taken: HashSet<String> = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(episodes_root(library_dir)) {
        for entry in entries.flatten() {
            // A store never collides with itself (resume goes through `open`).
            if entry.file_name().to_string_lossy() == capture_id {
                continue;
            }
            if let Ok(raw) =
                std::fs::read_to_string(entry.path().join(RECORD_FILE))
            {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw)
                {
                    taken.insert(library_id_key(&record.library_id));
                }
            }
        }
    }

    // A standalone restore or ingest may already occupy the deliverable path.
    // A new take store cannot establish ownership of those existing artifacts.
    let available = |id: &str| {
        !taken.contains(&library_id_key(id))
            && ["m4a", "sidecar.json", "recap.m4a"].iter().all(|suffix| {
                !library_dir.join(format!("{id}.{suffix}")).exists()
            })
    };
    let base = format!("{safe_show}/{safe_episode}");
    if available(&base) {
        return Ok(base);
    }
    for n in 2..10_000 {
        let candidate = format!("{safe_show}/{safe_episode} ({n})");
        if available(&candidate) {
            return Ok(candidate);
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Could not reserve a unique episode path",
    )
    .into())
}

/// Per-library-id store metadata for the episode list.
#[derive(Default)]
pub struct StoreMeta {
    pub take_count: usize,
    /// The durable capture identity — stable per real-world episode, unlike the
    /// recyclable `library_id`. Lets the client dedup local vs Drive episodes
    /// even when a freed library path has been reclaimed by a new episode.
    pub capture_id: String,
    /// The show name VERBATIM as the extension captured it ("Go! Live Your
    /// Way") — unlike the library path's sanitized folder. For display.
    pub show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013") — the library's
    /// grouping key where present (display names drift with UI language).
    pub show_id: Option<String>,
}

/// `library_id -> {take_count, capture_id}`, by scanning every store once.
/// Episodes with no store (legacy/ingested) are absent (the caller defaults
/// them to take_count 1 and no capture id).
pub fn store_index(library_dir: &Path) -> HashMap<String, StoreMeta> {
    let mut map = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(episodes_root(library_dir)) {
        for entry in entries.flatten() {
            if let Ok(raw) =
                std::fs::read_to_string(entry.path().join(RECORD_FILE))
            {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw)
                {
                    map.insert(
                        record.library_id,
                        StoreMeta {
                            take_count: record.take_order.len(),
                            capture_id: record.capture_id,
                            show: record.show,
                            show_id: record.show_id,
                        },
                    );
                }
            }
        }
    }
    map
}

/// Split a `<show>/<episode>` library id into its two components.
pub(super) fn split_library_id(library_id: &str) -> (String, String) {
    match library_id.split_once('/') {
        Some((show, episode)) => (show.to_string(), episode.to_string()),
        None => ("Unknown Show".to_string(), library_id.to_string()),
    }
}
