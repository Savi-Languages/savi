use super::*;

/// One persisted take's metadata (`takes/<id>/take.json`).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeRecord {
    pub take_id: String,
    /// Wall-clock finish time (ms since epoch) — display only.
    pub created_at_ms: i64,
    /// Merged, disjoint media-time ranges this take has audio for.
    pub covered_ranges: Vec<(i64, i64)>,
    /// Furthest media-time this take reaches (max covered end) — for display.
    pub duration_ms: i64,
    pub enabled: bool,
    /// Set on takes reconstructed from a synced (cloud) deliverable: the MD5
    /// of the remote audio it was rebuilt from — the idempotency key that
    /// stops a re-sync from importing the same file twice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_md5: Option<String>,
}

/// Episode-level metadata + the ordered take list (`episode.json`). The order
/// IS the priority: earliest entry wins overlaps.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EpisodeRecord {
    pub(super) episode_id: String,
    pub(super) capture_id: String,
    pub(super) show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013"). Display names are
    /// localized and drift with the profile language; this doesn't — clients
    /// group the library by it, name-falling-back where absent.
    #[serde(default)]
    pub(super) show_id: Option<String>,
    pub(super) title: Option<String>,
    pub(super) lang: Option<String>,
    pub(super) subtitles_format: String,
    /// Stable deliverable path `<safeShow>/<safeEpisode>` — assigned once on
    /// first finish and kept across re-captures even if the scraped title
    /// drifts, so the episode file never moves out from under the user.
    pub(super) library_id: String,
    pub(super) take_order: Vec<String>,
    #[serde(default)]
    pub(super) sync_owner: Option<String>,
    #[serde(default)]
    pub(super) sync_generation: Option<String>,
    #[serde(default = "one")]
    pub(super) next_take_seq: u64,
}

fn one() -> u64 {
    1
}

pub(super) const RECORD_FILE: &str = "episode.json";

pub(super) fn episodes_root(library_dir: &Path) -> PathBuf {
    library_dir.join(".episodes")
}
