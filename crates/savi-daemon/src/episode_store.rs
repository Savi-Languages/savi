//! Persistent per-episode multi-take store.
//!
//! A capture "finish" no longer overwrites the episode — it appends a TAKE
//! (one watch session's media-time-true audio + the media ranges it covers)
//! to a durable store keyed by the STABLE episode id, then rebuilds the
//! condensed deliverable from the current selection. Re-watching the same
//! episode adds a take; overlaps resolve by PRIORITY (first take wins by
//! default), so already-captured minutes are kept and only genuinely-new
//! minutes are added. The user reorders / disables / deletes takes from the
//! dashboard, and the deliverable is rebuilt to match.
//!
//! Layout, under `<library>/.episodes/<captureId>/`:
//! ```text
//!   episode.json              EpisodeRecord (metadata + ordered take ids)
//!   subtitles.<fmt>           latest subtitle track for the episode
//!   takes/<takeId>/take.m4a   one take's media-time-true audio (AAC)
//!   takes/<takeId>/take.json  TakeRecord (createdAt, coveredRanges, enabled)
//! ```
//!
//! The take audio is the internal accumulator; the user-facing artifact stays
//! the condensed `<library>/<show>/<episode>.m4a` (+ sidecar) that
//! [`rebuild_deliverable`] re-cuts from the enabled takes.

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::condense::{self, CondenseOutput, Sidecar};

use crate::capture::{merge_ranges, sanitize, stitch_to_wav, subtract_interval, CaptureError, StitchStep};

/// Milliseconds since the Unix epoch (capture finish time). `0` if the clock
/// is somehow before the epoch — only ever used as a display timestamp.
pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ── Take-level overlap resolution ────────────────────────────────────────

/// One take's media-time-true audio + the media ranges it carries (merged,
/// disjoint). Unlike raw segments, take audio is already placed at media time
/// (file offset == media time), so stitching needs no tempo/rate correction —
/// only atrim + adelay.
#[derive(Debug, Clone)]
pub struct TakeLayer {
    pub audio: PathBuf,
    pub covered: Vec<(i64, i64)>,
}

/// Resolve cross-take overlaps by PRIORITY ORDER (index 0 wins). A take is
/// heard only where no higher-priority take already covers that media time —
/// so passing takes earliest-first yields "first capture wins", and the
/// non-overlapping minutes of every take are always included. Reuses the M2
/// [`StitchStep`] path (rate 1.0; source offset == media offset). Pure —
/// unit-tested without ffmpeg.
pub fn plan_take_stitch(layers: &[TakeLayer]) -> Vec<StitchStep> {
    let mut steps = Vec::new();
    for (i, layer) in layers.iter().enumerate() {
        // This take's winning ranges = its coverage minus every
        // higher-priority take's coverage.
        let mut win = merge_ranges(layer.covered.clone());
        for higher in &layers[..i] {
            for &(lo, hi) in &higher.covered {
                win = subtract_interval(win, lo, hi);
                if win.is_empty() {
                    break;
                }
            }
            if win.is_empty() {
                break;
            }
        }
        for (a, b) in win {
            steps.push(StitchStep {
                input: layer.audio.clone(),
                delay_ms: a,
                // Take audio is media-true: the source offset for media time m
                // is exactly m (no playback-rate speedup to undo).
                trim_start_ms: a,
                trim_end_ms: b,
                atempo: None,
            });
        }
    }
    steps.sort_by_key(|s| s.delay_ms);
    steps
}

/// Rebuild media-time-true audio from a synced deliverable: the condensed
/// `.m4a` + its sidecar's span map (each span records where a kept stretch
/// lives in SOURCE time and where it landed in CONDENSED time). This is the
/// inverse of `condense` as far as dialogue goes — unsubtitled gaps were
/// dropped at condense time and stay dropped, which loses nothing here: the
/// result only ever feeds [`rebuild_deliverable`], which re-condenses anyway.
/// Writes `out` (encoded by extension, `.m4a` for AAC) and returns the
/// merged source-time ranges the reconstruction covers. Blocking (ffmpeg).
pub fn reconstruct_media_true(
    sidecar: &Sidecar,
    condensed_audio: &Path,
    out: &Path,
) -> Result<Vec<(i64, i64)>, CaptureError> {
    let mut steps = Vec::new();
    let mut covered = Vec::new();
    for span in &sidecar.spans {
        let len = span.source_end_ms - span.source_start_ms;
        if len <= 0 {
            continue;
        }
        steps.push(StitchStep {
            input: condensed_audio.to_path_buf(),
            delay_ms: span.source_start_ms,
            trim_start_ms: span.condensed_start_ms,
            trim_end_ms: span.condensed_start_ms + len,
            atempo: None,
        });
        covered.push((span.source_start_ms, span.source_end_ms));
    }
    if steps.is_empty() {
        return Err(CaptureError::NoSegments);
    }
    steps.sort_by_key(|s| s.delay_ms);
    stitch_to_wav(&steps, out)?;
    Ok(merge_ranges(covered))
}

// ── On-disk records ──────────────────────────────────────────────────────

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
struct EpisodeRecord {
    episode_id: String,
    capture_id: String,
    show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013"). Display names are
    /// localized and drift with the profile language; this doesn't — clients
    /// group the library by it, name-falling-back where absent.
    #[serde(default)]
    show_id: Option<String>,
    title: Option<String>,
    lang: Option<String>,
    subtitles_format: String,
    /// Stable deliverable path `<safeShow>/<safeEpisode>` — assigned once on
    /// first finish and kept across re-captures even if the scraped title
    /// drifts, so the episode file never moves out from under the user.
    library_id: String,
    take_order: Vec<String>,
    #[serde(default = "one")]
    next_take_seq: u64,
}

fn one() -> u64 {
    1
}

const RECORD_FILE: &str = "episode.json";

fn episodes_root(library_dir: &Path) -> PathBuf {
    library_dir.join(".episodes")
}

/// A durable per-episode store. Mutations persist `episode.json` atomically.
pub struct EpisodeStore {
    dir: PathBuf, // <library>/.episodes/<captureId>
    record: EpisodeRecord,
}

impl EpisodeStore {
    /// Open the store for `capture_id`, or `None` if it doesn't exist yet.
    pub fn open(library_dir: &Path, capture_id: &str) -> Result<Option<EpisodeStore>, CaptureError> {
        let dir = episodes_root(library_dir).join(capture_id);
        match std::fs::read_to_string(dir.join(RECORD_FILE)) {
            Ok(raw) => Ok(Some(EpisodeStore { dir, record: serde_json::from_str(&raw)? })),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// Open the existing store (refreshing latest-known show/title/lang and
    /// subtitle format) or create a fresh one with a collision-safe
    /// `library_id`. The take list and `library_id` are preserved on resume.
    #[allow(clippy::too_many_arguments)]
    pub fn open_or_create(
        library_dir: &Path,
        episode_id: &str,
        capture_id: &str,
        show: Option<String>,
        show_id: Option<String>,
        title: Option<String>,
        lang: Option<String>,
        subtitles_format: &str,
    ) -> Result<EpisodeStore, CaptureError> {
        if let Some(mut store) = Self::open(library_dir, capture_id)? {
            if show.is_some() {
                store.record.show = show;
            }
            if show_id.is_some() {
                store.record.show_id = show_id;
            }
            if title.is_some() {
                store.record.title = title;
            }
            if lang.is_some() {
                store.record.lang = lang;
            }
            store.record.subtitles_format = subtitles_format.to_string();
            store.persist()?;
            return Ok(store);
        }

        let library_id = assign_library_id(library_dir, capture_id, show.as_deref(), title.as_deref());
        let record = EpisodeRecord {
            episode_id: episode_id.to_string(),
            capture_id: capture_id.to_string(),
            show,
            show_id,
            title,
            lang,
            subtitles_format: subtitles_format.to_string(),
            library_id,
            take_order: Vec::new(),
            next_take_seq: 1,
        };
        let store = EpisodeStore { dir: episodes_root(library_dir).join(capture_id), record };
        store.persist()?;
        Ok(store)
    }

    /// Propagate the latest-read show name to every sibling store of the same
    /// show. Display names are localized and drift with the streaming
    /// profile's UI language ("Go! Live Your Way" → "Go! Vive a tu Manera");
    /// the newest capture's verbatim name wins everywhere so one library never
    /// mixes naming eras. Keyed strictly on the STABLE `show_id` — name-only
    /// episodes can't be updated safely (two shows can share a display name).
    /// Returns how many records were rewritten.
    pub fn refresh_show_name(library_dir: &Path, show_id: &str, show: &str) -> usize {
        let entries = match std::fs::read_dir(episodes_root(library_dir)) {
            Ok(e) => e,
            Err(_) => return 0,
        };
        let mut updated = 0;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(raw) = std::fs::read_to_string(path.join(RECORD_FILE)) else { continue };
            let Ok(mut record) = serde_json::from_str::<EpisodeRecord>(&raw) else { continue };
            if record.show_id.as_deref() != Some(show_id) || record.show.as_deref() == Some(show) {
                continue;
            }
            record.show = Some(show.to_string());
            if (EpisodeStore { dir: path, record }).persist().is_ok() {
                updated += 1;
            }
        }
        updated
    }

    /// Find the store whose deliverable path is `library_id` (`<show>/<ep>`),
    /// by scanning `.episodes/*/episode.json`. `None` if no store claims it.
    pub fn find_by_library_id(
        library_dir: &Path,
        library_id: &str,
    ) -> Result<Option<EpisodeStore>, CaptureError> {
        let entries = match std::fs::read_dir(episodes_root(library_dir)) {
            Ok(e) => e,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(raw) = std::fs::read_to_string(path.join(RECORD_FILE)) {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw) {
                    if record.library_id == library_id {
                        return Ok(Some(EpisodeStore { dir: path, record }));
                    }
                }
            }
        }
        Ok(None)
    }

    fn persist(&self) -> Result<(), CaptureError> {
        std::fs::create_dir_all(&self.dir)?;
        let json = serde_json::to_string_pretty(&self.record)?;
        let final_path = self.dir.join(RECORD_FILE);
        let tmp = self.dir.join(format!("{RECORD_FILE}.tmp"));
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &final_path)?;
        Ok(())
    }

    pub fn library_id(&self) -> &str {
        &self.record.library_id
    }
    /// The durable episode identity (deterministic per real-world episode,
    /// e.g. `netflix_81234`). Unlike `library_id`, which returns to the free
    /// pool once a store is deleted, this never gets recycled — it's what
    /// audio sync keys Drive files on.
    pub fn capture_id(&self) -> &str {
        &self.record.capture_id
    }
    pub fn subtitles_format(&self) -> &str {
        &self.record.subtitles_format
    }
    pub fn title(&self) -> Option<&str> {
        self.record.title.as_deref()
    }
    pub fn lang(&self) -> Option<&str> {
        self.record.lang.as_deref()
    }
    pub fn show(&self) -> Option<&str> {
        self.record.show.as_deref()
    }
    pub fn show_id(&self) -> Option<&str> {
        self.record.show_id.as_deref()
    }
    /// Wall-clock time of the NEWEST take (max over `created_at_ms`), or
    /// `None` when the store has no takes yet. The audio-sync quiescence
    /// signal: an episode captured minutes ago is probably still being
    /// watched, so uploading (and then deleting it locally) waits.
    pub fn last_take_at_ms(&self) -> Result<Option<i64>, CaptureError> {
        Ok(self.takes()?.iter().map(|t| t.created_at_ms).max())
    }
    /// Take ids in priority order (index 0 wins overlaps).
    pub fn take_ids(&self) -> &[String] {
        &self.record.take_order
    }

    fn takes_dir(&self) -> PathBuf {
        self.dir.join("takes")
    }
    pub fn take_audio_path(&self, take_id: &str) -> PathBuf {
        self.takes_dir().join(take_id).join("take.m4a")
    }
    fn take_record_path(&self, take_id: &str) -> PathBuf {
        self.takes_dir().join(take_id).join("take.json")
    }
    pub fn subtitles_path(&self) -> PathBuf {
        self.dir.join(format!("subtitles.{}", self.record.subtitles_format))
    }

    /// Read one take's metadata. Errors if the take id is unknown.
    pub fn take(&self, take_id: &str) -> Result<TakeRecord, CaptureError> {
        let raw = std::fs::read_to_string(self.take_record_path(take_id))
            .map_err(|_| CaptureError::UnknownTake(take_id.to_string()))?;
        Ok(serde_json::from_str(&raw)?)
    }

    /// All takes in priority order.
    pub fn takes(&self) -> Result<Vec<TakeRecord>, CaptureError> {
        self.record.take_order.iter().map(|id| self.take(id)).collect()
    }

    pub fn write_subtitles(&self, content: &str, format: &str) -> Result<(), CaptureError> {
        std::fs::create_dir_all(&self.dir)?;
        std::fs::write(self.dir.join(format!("subtitles.{format}")), content)?;
        Ok(())
    }

    /// Append a new take: copy its media-time-true audio into the store, write
    /// its record, and add it to the end of the priority order (lowest
    /// priority — existing takes still win their overlaps). Returns the new
    /// take id.
    pub fn add_take(
        &mut self,
        audio_src: &Path,
        covered: Vec<(i64, i64)>,
        created_at_ms: i64,
    ) -> Result<String, CaptureError> {
        self.add_take_inner(audio_src, covered, created_at_ms, None)
    }

    /// [`Self::add_take`] for a take reconstructed from a synced (cloud)
    /// deliverable, stamped with the remote audio's MD5 so a re-sync never
    /// imports the same file twice (see [`Self::has_import`]). Appended like
    /// any take — lowest priority, so locally-captured audio (one encode
    /// generation fresher) wins overlaps and the import only fills gaps.
    pub fn add_imported_take(
        &mut self,
        audio_src: &Path,
        covered: Vec<(i64, i64)>,
        created_at_ms: i64,
        source_md5: &str,
    ) -> Result<String, CaptureError> {
        self.add_take_inner(audio_src, covered, created_at_ms, Some(source_md5.to_string()))
    }

    /// True when a take was already imported from remote audio with this MD5.
    pub fn has_import(&self, source_md5: &str) -> Result<bool, CaptureError> {
        Ok(self.takes()?.iter().any(|t| t.source_md5.as_deref() == Some(source_md5)))
    }

    fn add_take_inner(
        &mut self,
        audio_src: &Path,
        covered: Vec<(i64, i64)>,
        created_at_ms: i64,
        source_md5: Option<String>,
    ) -> Result<String, CaptureError> {
        let covered = merge_ranges(covered);
        let duration_ms = covered.iter().map(|&(_, e)| e).max().unwrap_or(0);
        let take_id = format!("take-{:04}", self.record.next_take_seq);
        let take_dir = self.takes_dir().join(&take_id);
        std::fs::create_dir_all(&take_dir)?;
        std::fs::copy(audio_src, take_dir.join("take.m4a"))?;

        let record = TakeRecord {
            take_id: take_id.clone(),
            created_at_ms,
            covered_ranges: covered,
            duration_ms,
            enabled: true,
            source_md5,
        };
        std::fs::write(take_dir.join("take.json"), serde_json::to_string_pretty(&record)?)?;

        self.record.take_order.push(take_id.clone());
        self.record.next_take_seq += 1;
        self.persist()?;
        Ok(take_id)
    }

    /// Enable/disable a take (disabled takes are excluded from the rebuild).
    pub fn set_enabled(&mut self, take_id: &str, enabled: bool) -> Result<(), CaptureError> {
        let mut record = self.take(take_id)?;
        record.enabled = enabled;
        std::fs::write(self.take_record_path(take_id), serde_json::to_string_pretty(&record)?)?;
        Ok(())
    }

    /// Set the priority order. `new_order` must be a permutation of the
    /// existing take ids (no adds/drops).
    pub fn set_order(&mut self, new_order: Vec<String>) -> Result<(), CaptureError> {
        let current: HashSet<&String> = self.record.take_order.iter().collect();
        let next: HashSet<&String> = new_order.iter().collect();
        if next.len() != new_order.len() || current != next {
            return Err(CaptureError::UnknownTake(
                "order must be a permutation of the existing take ids".to_string(),
            ));
        }
        self.record.take_order = new_order;
        self.persist()?;
        Ok(())
    }

    /// Remove a take (its audio + record) and drop it from the order.
    pub fn delete_take(&mut self, take_id: &str) -> Result<(), CaptureError> {
        if !self.record.take_order.iter().any(|t| t == take_id) {
            return Err(CaptureError::UnknownTake(take_id.to_string()));
        }
        let _ = std::fs::remove_dir_all(self.takes_dir().join(take_id));
        self.record.take_order.retain(|t| t != take_id);
        self.persist()?;
        Ok(())
    }

    /// Enabled takes as [`TakeLayer`]s, in priority order.
    fn enabled_layers(&self) -> Result<Vec<TakeLayer>, CaptureError> {
        let mut layers = Vec::new();
        for id in &self.record.take_order {
            let record = self.take(id)?;
            if record.enabled {
                layers.push(TakeLayer {
                    audio: self.take_audio_path(id),
                    covered: record.covered_ranges,
                });
            }
        }
        Ok(layers)
    }
}

/// Assign a collision-safe deliverable path `<safeShow>/<safeEpisode>`. If a
/// DIFFERENT store already claims it, suffix the episode with ` (n)` so two
/// distinct episodes that sanitize to the same name never share one file.
fn assign_library_id(
    library_dir: &Path,
    capture_id: &str,
    show: Option<&str>,
    title: Option<&str>,
) -> String {
    let safe_show = show.and_then(sanitize).unwrap_or_else(|| "Unknown Show".to_string());
    let safe_episode = title.and_then(sanitize).unwrap_or_else(|| capture_id.to_string());

    let mut taken: HashSet<String> = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(episodes_root(library_dir)) {
        for entry in entries.flatten() {
            // A store never collides with itself (resume goes through `open`).
            if entry.file_name().to_string_lossy() == capture_id {
                continue;
            }
            if let Ok(raw) = std::fs::read_to_string(entry.path().join(RECORD_FILE)) {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw) {
                    taken.insert(record.library_id);
                }
            }
        }
    }

    let base = format!("{safe_show}/{safe_episode}");
    if !taken.contains(&base) {
        return base;
    }
    for n in 2..10_000 {
        let candidate = format!("{safe_show}/{safe_episode} ({n})");
        if !taken.contains(&candidate) {
            return candidate;
        }
    }
    base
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
            if let Ok(raw) = std::fs::read_to_string(entry.path().join(RECORD_FILE)) {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw) {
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
fn split_library_id(library_id: &str) -> (String, String) {
    match library_id.split_once('/') {
        Some((show, episode)) => (show.to_string(), episode.to_string()),
        None => ("Unknown Show".to_string(), library_id.to_string()),
    }
}

/// Rebuild `<library>/<show>/<episode>.{m4a,sidecar.json}` from the store's
/// currently-enabled takes (priority order resolves overlaps). Blocking —
/// call via `spawn_blocking`. Errors with [`CaptureError::NoEnabledTakes`] if
/// nothing is enabled (the caller guards against that).
pub fn rebuild_deliverable(
    store: &EpisodeStore,
    library_dir: &Path,
) -> Result<CondenseOutput, CaptureError> {
    rebuild_deliverable_with_origin(store, library_dir, "direct_rebuild")
}

pub(crate) fn rebuild_deliverable_with_origin(
    store: &EpisodeStore, library_dir: &Path, origin: &'static str,
) -> Result<CondenseOutput, CaptureError> {
    let mut trace = crate::capture_diagnostics::Attempt::new(library_dir, store.capture_id(), "rebuild", origin);
    trace.stage("load_takes", serde_json::json!({"libraryId": store.library_id()}));
    let result = (|| -> Result<CondenseOutput, CaptureError> {
    let mut layers = store.enabled_layers()?;
    if layers.is_empty() {
        return Err(CaptureError::NoEnabledTakes);
    }
    // A silent old take must not win an overlap against a usable rewatch.
    // Filter BEFORE priority arbitration, including legacy take metadata.
    // Condensing only after stitching removed the silence too late: the
    // replacement audio had already been excluded from the master.
    trace.stage("measure_silence", serde_json::json!({"enabledTakes":layers.len()}));
    for layer in &mut layers {
        if let Some(silences) = condense::silent_ranges(&layer.audio) {
            layer.covered = condense::subtract_ranges(&layer.covered, &silences);
        }
    }
    if layers.iter().all(|layer| layer.covered.is_empty()) {
        return Err(condense::CondenseError::NoAudibleAudio.into());
    }

    let (show, episode) = split_library_id(store.library_id());
    let show_dir = library_dir.join(&show);
    std::fs::create_dir_all(&show_dir)?;

    // Stitch the chosen take audio onto the media timeline, then condense.
    let steps = plan_take_stitch(&layers);
    let master = store.dir.join("master.wav");
    trace.stage("stitch_master", serde_json::json!({"clips":steps.len()}));
    stitch_to_wav(&steps, &master)?;

    let covered =
        merge_ranges(layers.iter().flat_map(|l| l.covered.iter().copied()).collect::<Vec<_>>());
    trace.stage("encode_deliverable", serde_json::json!({"masterBytes":std::fs::metadata(&master).ok().map(|m|m.len())}));
    let output = condense::condense(&store.subtitles_path(), &master, &show_dir, &episode, Some(&covered));
    let _ = std::fs::remove_file(&master);
    let output = output?;

    // Patch sidecar title/lang + show identity from the store metadata
    // (condense only knows the file stem). show/showId travel with the
    // deliverable through upload → restore, so an episode whose take store is
    // gone still groups with its show after a display-name change.
    let sidecar_path = show_dir.join(format!("{episode}.sidecar.json"));
    if let Ok(raw) = std::fs::read_to_string(&sidecar_path) {
        if let Ok(mut sidecar) = serde_json::from_str::<Sidecar>(&raw) {
            sidecar.title = Some(store.title().map(str::to_string).unwrap_or_else(|| episode.clone()));
            if store.lang().is_some() {
                sidecar.lang = store.lang().map(str::to_string);
            }
            if store.show().is_some() {
                sidecar.show = store.show().map(str::to_string);
            }
            if store.show_id().is_some() {
                sidecar.show_id = store.show_id().map(str::to_string);
            }
            if let Ok(pretty) = serde_json::to_string_pretty(&sidecar) {
                let _ = std::fs::write(&sidecar_path, pretty);
            }
        }
    }

    Ok(output)
    })();
    let facts = match &result {
        Ok(out) => serde_json::json!({"lines":out.total_lines,"durationMs":out.kept_duration_ms,"audioBytes":std::fs::metadata(&out.audio_path).ok().map(|m|m.len())}),
        Err(_) => serde_json::json!({}),
    };
    trace.finish(&result, facts);
    result
}

/// Remove EVERY local artifact of an episode after a confirmed cloud upload
/// (audio sync): the deliverable `.m4a` + `.sidecar.json` + `.recap.m4a`, the
/// whole take store `.episodes/<captureId>/`, and the show folder if that
/// left it empty. Returns the library-relative paths actually removed.
/// Missing pieces are skipped, not errors — the operation is idempotent.
pub fn delete_episode_artifacts(
    library_dir: &Path,
    library_id: &str,
) -> Result<Vec<String>, CaptureError> {
    let mut deleted = Vec::new();
    for suffix in ["m4a", "sidecar.json", "recap.m4a"] {
        let rel = format!("{library_id}.{suffix}");
        match std::fs::remove_file(library_dir.join(&rel)) {
            Ok(()) => deleted.push(rel),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    if let Some(store) = EpisodeStore::find_by_library_id(library_dir, library_id)? {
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

#[cfg(test)]
mod tests {
    use super::*;

    // ── plan_take_stitch (pure) ──────────────────────────────────────────

    fn layer(audio: &str, covered: &[(i64, i64)]) -> TakeLayer {
        TakeLayer { audio: PathBuf::from(format!("/tmp/{audio}.m4a")), covered: covered.to_vec() }
    }

    /// (media start, media end, source file stem) per clip.
    fn clips(steps: &[StitchStep]) -> Vec<(i64, i64, String)> {
        steps
            .iter()
            .map(|s| {
                let name = s.input.file_stem().unwrap().to_string_lossy().into_owned();
                (s.delay_ms, s.delay_ms + (s.trim_end_ms - s.trim_start_ms), name)
            })
            .collect()
    }

    #[test]
    fn non_overlapping_takes_are_both_included_whole() {
        // Take A covers 0..20min; take B covers 40..60min — disjoint.
        let steps = plan_take_stitch(&[
            layer("A", &[(0, 1_200_000)]),
            layer("B", &[(2_400_000, 3_600_000)]),
        ]);
        assert_eq!(
            clips(&steps),
            vec![(0, 1_200_000, "A".into()), (2_400_000, 3_600_000, "B".into())]
        );
    }

    #[test]
    fn first_take_wins_the_overlap_by_default() {
        // A = 0..20min, B = 15..35min. Priority order [A, B] → A keeps the
        // 15..20 overlap; B contributes only the new 20..35.
        let steps = plan_take_stitch(&[
            layer("A", &[(0, 1_200_000)]),
            layer("B", &[(900_000, 2_100_000)]),
        ]);
        assert_eq!(
            clips(&steps),
            vec![(0, 1_200_000, "A".into()), (1_200_000, 2_100_000, "B".into())]
        );
    }

    #[test]
    fn reordering_makes_the_later_take_win_the_overlap() {
        // Same two takes, priority [B, A] → B keeps 15..35; A contributes
        // only the earlier 0..15.
        let steps = plan_take_stitch(&[
            layer("B", &[(900_000, 2_100_000)]),
            layer("A", &[(0, 1_200_000)]),
        ]);
        assert_eq!(
            clips(&steps),
            vec![(0, 900_000, "A".into()), (900_000, 2_100_000, "B".into())]
        );
    }

    #[test]
    fn a_take_fully_covered_by_a_higher_priority_take_contributes_nothing() {
        let steps = plan_take_stitch(&[
            layer("A", &[(0, 1_200_000)]),
            layer("B", &[(300_000, 900_000)]),
        ]);
        assert_eq!(clips(&steps), vec![(0, 1_200_000, "A".into())]);
        assert!(steps.iter().all(|s| !s.input.ends_with("B.m4a")), "B is fully shadowed");
    }

    #[test]
    fn fully_overlapping_rewatch_adds_no_new_audio() {
        // Re-watching exactly what's already covered → second take is a no-op.
        let steps = plan_take_stitch(&[layer("A", &[(0, 600_000)]), layer("B", &[(0, 600_000)])]);
        assert_eq!(clips(&steps), vec![(0, 600_000, "A".into())]);
    }

    // ── Store persistence (no ffmpeg) ────────────────────────────────────

    fn dummy_audio(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, b"fake-aac-bytes").unwrap();
        p
    }

    #[test]
    fn create_add_takes_and_round_trip_through_a_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path();
        let src = dummy_audio(lib, "src.m4a");

        let mut store = EpisodeStore::open_or_create(
            lib,
            "netflix:81",
            "netflix_81",
            Some("My Show".into()),
            None,
            Some("Ep 1".into()),
            Some("ja".into()),
            "srt",
        )
        .unwrap();
        assert_eq!(store.library_id(), "My Show/Ep 1");
        store.write_subtitles("1\n00:00:00,000 --> 00:00:01,000\nhi\n", "srt").unwrap();
        let t1 = store.add_take(&src, vec![(0, 1_200_000)], 1000).unwrap();
        let t2 = store.add_take(&src, vec![(900_000, 2_100_000)], 2000).unwrap();
        assert_eq!((t1.as_str(), t2.as_str()), ("take-0001", "take-0002"));

        // Reopen from disk: order, metadata, and take records survive.
        let reopened = EpisodeStore::open(lib, "netflix_81").unwrap().unwrap();
        assert_eq!(reopened.take_ids(), &["take-0001", "take-0002"]);
        let takes = reopened.takes().unwrap();
        assert_eq!(takes.len(), 2);
        assert_eq!(takes[0].covered_ranges, vec![(0, 1_200_000)]);
        assert_eq!(takes[0].duration_ms, 1_200_000);
        assert!(takes[0].enabled && takes[1].enabled);
        assert_eq!(takes[1].created_at_ms, 2000);
        assert!(reopened.take_audio_path("take-0001").exists());
        assert_eq!(reopened.subtitles_path(), reopened.dir.join("subtitles.srt"));
    }

    #[test]
    fn open_or_create_resumes_keeping_library_id_and_order() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path();
        let src = dummy_audio(lib, "src.m4a");

        let mut a = EpisodeStore::open_or_create(
            lib, "ep", "ep", Some("Show".into()), None, Some("First Name".into()), None, "srt",
        )
        .unwrap();
        a.add_take(&src, vec![(0, 1000)], 1).unwrap();
        let library_id = a.library_id().to_string();

        // Re-capture with a DIFFERENT scraped title → same store, same path,
        // existing take preserved, metadata refreshed.
        let b = EpisodeStore::open_or_create(
            lib, "ep", "ep", Some("Show".into()), None, Some("Drifted Name".into()), Some("ja".into()), "srt",
        )
        .unwrap();
        assert_eq!(b.library_id(), library_id, "library_id stays put across re-captures");
        assert_eq!(b.take_ids(), &["take-0001"], "existing take kept");
        assert_eq!(b.title(), Some("Drifted Name"));
        assert_eq!(b.lang(), Some("ja"));
    }

    #[test]
    fn refresh_show_name_updates_same_show_only_and_is_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path();
        let mk = |cid: &str, show: &str, show_id: Option<&str>| {
            EpisodeStore::open_or_create(
                lib,
                cid,
                cid,
                Some(show.into()),
                show_id.map(str::to_string),
                Some(format!("Ep {cid}")),
                None,
                "srt",
            )
            .unwrap();
        };
        mk("e1", "Go! Live Your Way", Some("netflix:80"));
        mk("e2", "Go! Live Your Way", Some("netflix:80"));
        mk("other", "Other Show", Some("netflix:99"));
        mk("noid", "Go! Live Your Way", None);

        let updated = EpisodeStore::refresh_show_name(lib, "netflix:80", "Go! Vive a tu Manera");
        assert_eq!(updated, 2, "both same-show siblings rewritten");

        let show_of =
            |cid: &str| EpisodeStore::open(lib, cid).unwrap().unwrap().record.show.unwrap();
        assert_eq!(show_of("e1"), "Go! Vive a tu Manera");
        assert_eq!(show_of("e2"), "Go! Vive a tu Manera");
        assert_eq!(show_of("other"), "Other Show", "different show untouched");
        assert_eq!(show_of("noid"), "Go! Live Your Way", "no stable id → never renamed");

        // Same name again → nothing left to rewrite.
        assert_eq!(EpisodeStore::refresh_show_name(lib, "netflix:80", "Go! Vive a tu Manera"), 0);
    }

    #[test]
    fn distinct_episodes_that_sanitize_alike_get_unique_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path();
        let a =
            EpisodeStore::open_or_create(lib, "a", "a", Some("Show".into()), None, Some("Ep".into()), None, "srt")
                .unwrap();
        let b =
            EpisodeStore::open_or_create(lib, "b", "b", Some("Show".into()), None, Some("Ep".into()), None, "srt")
                .unwrap();
        assert_eq!(a.library_id(), "Show/Ep");
        assert_eq!(b.library_id(), "Show/Ep (2)", "collision suffixed");

        let index = store_index(lib);
        assert_eq!(index.get("Show/Ep").map(|m| m.take_count), Some(0));
        assert_eq!(index.get("Show/Ep (2)").map(|m| m.take_count), Some(0));
        // Distinct capture ids even though the paths collide-and-suffix.
        assert_eq!(index.get("Show/Ep").map(|m| m.capture_id.as_str()), Some("a"));
        assert_eq!(index.get("Show/Ep (2)").map(|m| m.capture_id.as_str()), Some("b"));
    }

    #[test]
    fn enable_reorder_delete_and_find_by_library_id() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path();
        let src = dummy_audio(lib, "src.m4a");

        let mut store = EpisodeStore::open_or_create(
            lib, "ep", "ep", Some("S".into()), None, Some("E".into()), None, "srt",
        )
        .unwrap();
        store.add_take(&src, vec![(0, 1000)], 1).unwrap();
        store.add_take(&src, vec![(1000, 2000)], 2).unwrap();

        store.set_enabled("take-0001", false).unwrap();
        assert!(!store.take("take-0001").unwrap().enabled);

        store.set_order(vec!["take-0002".into(), "take-0001".into()]).unwrap();
        assert_eq!(store.take_ids(), &["take-0002", "take-0001"]);
        // A non-permutation is rejected.
        assert!(store.set_order(vec!["take-0002".into()]).is_err());
        assert!(store.set_order(vec!["take-0002".into(), "take-9999".into()]).is_err());

        // Resolve back from the deliverable path.
        let found = EpisodeStore::find_by_library_id(lib, "S/E").unwrap().unwrap();
        assert_eq!(found.take_ids().len(), 2);
        assert!(EpisodeStore::find_by_library_id(lib, "S/missing").unwrap().is_none());

        store.delete_take("take-0001").unwrap();
        assert_eq!(store.take_ids(), &["take-0002"]);
        assert!(!store.take_audio_path("take-0001").exists());
        assert!(store.take("take-0001").is_err());
    }

    // ── Rebuild (gated on ffmpeg) ────────────────────────────────────────

    fn ffmpeg_available() -> bool {
        crate::proc::tool("ffmpeg")
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn tone(dir: &Path, name: &str, freq: u32, secs: u32) -> PathBuf {
        let p = dir.join(name);
        let ok = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-f", "lavfi", "-i"])
            .arg(format!("sine=frequency={freq}:duration={secs}"))
            .args(["-c:a", "aac"])
            .arg(&p)
            .output()
            .unwrap();
        assert!(ok.status.success(), "tone gen: {}", String::from_utf8_lossy(&ok.stderr));
        p
    }

    fn line(idx: u32, start_s: &str, end_s: &str, text: &str) -> String {
        format!("{idx}\n00:00:{start_s},000 --> 00:00:{end_s},000\n{text}\n\n")
    }

    #[test]
    fn reconstruct_media_true_places_condensed_spans_back_at_source_time() {
        if !ffmpeg_available() {
            eprintln!("skipping reconstruct_media_true: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        // A 4 s condensed file standing in for a synced deliverable; its
        // sidecar says the first 2 s came from source 10–12 s and the second
        // 2 s from source 30–32 s.
        let condensed = tone(tmp.path(), "condensed.m4a", 440, 4);
        let sidecar = Sidecar {
            title: None,
            source: None,
            lang: None,
            show: None,
            show_id: None,
            caption_trust: None,
            spans: vec![
                condense::SidecarSpan {
                    source_start_ms: 10_000,
                    source_end_ms: 12_000,
                    condensed_start_ms: 0,
                },
                condense::SidecarSpan {
                    source_start_ms: 30_000,
                    source_end_ms: 32_000,
                    condensed_start_ms: 2_000,
                },
            ],
            lines: vec![],
        };

        let out = tmp.path().join("reconstructed.m4a");
        let covered = reconstruct_media_true(&sidecar, &condensed, &out).unwrap();
        assert_eq!(covered, vec![(10_000, 12_000), (30_000, 32_000)]);

        // Media-true: the file must reach out to ~32 s (the furthest source
        // range), not the 4 s of condensed audio it was cut from.
        let ms = crate::capture::measure_audio_ms(&out).unwrap();
        assert!((31_500..=32_800).contains(&ms), "expected ~32s of media-true audio, got {ms}ms");
    }

    #[test]
    fn reconstruct_media_true_rejects_an_empty_span_map() {
        let tmp = tempfile::tempdir().unwrap();
        let sidecar = Sidecar {
            title: None,
            source: None,
            lang: None,
            show: None,
            show_id: None,
            caption_trust: None,
            spans: vec![],
            lines: vec![],
        };
        let out = tmp.path().join("out.m4a");
        assert!(reconstruct_media_true(&sidecar, &out, &out).is_err());
    }

    #[test]
    fn rewatch_fills_silence_claimed_by_an_older_take() {
        if !ffmpeg_available() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path().join("library");
        let first = tmp.path().join("first.m4a");
        let raw = tone(tmp.path(), "raw.m4a", 440, 3);
        let result = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-i"])
            .arg(raw)
            .args(["-af", "apad=pad_dur=3", "-c:a", "aac"])
            .arg(&first)
            .output()
            .unwrap();
        assert!(result.status.success());
        let rewatch = tone(tmp.path(), "rewatch.m4a", 660, 6);
        let mut store = EpisodeStore::open_or_create(
            &lib,
            "ep",
            "ep",
            Some("Show".into()),
            None,
            Some("Ep".into()),
            Some("es".into()),
            "srt",
        )
        .unwrap();
        store
            .write_subtitles(
                &format!(
                    "{}{}",
                    line(1, "00", "02", "uno"),
                    line(2, "04", "05", "dos")
                ),
                "srt",
            )
            .unwrap();
        store.add_take(&first, vec![(0, 6000)], 1).unwrap();
        assert_eq!(rebuild_deliverable(&store, &lib).unwrap().total_lines, 1);
        store.add_take(&rewatch, vec![(0, 6000)], 2).unwrap();
        assert_eq!(
            rebuild_deliverable(&store, &lib).unwrap().total_lines,
            2,
            "first-take priority must not hide later audio behind recorded silence"
        );
    }

    #[test]
    fn rebuild_merges_two_takes_and_reorder_changes_the_winner() {
        if !ffmpeg_available() {
            eprintln!("skipping rebuild_merges_two_takes: ffmpeg not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path().join("library");
        std::fs::create_dir_all(&lib).unwrap();

        // Take 1 (media-true): tone at 0..3s, silence to 6s (covers 0..3s).
        // Take 2 (media-true): silence 0..3s, tone at 3..6s (covers 3..6s).
        // Together they should yield dialogue at lines in 0..3 and 3..6.
        let take1 = tone(tmp.path(), "t1.m4a", 440, 3); // 0..3s of audio
        // Build a 0..6 file with tone only in 3..6 for take 2 by delaying.
        let take2 = {
            let raw = tone(tmp.path(), "t2raw.m4a", 660, 3);
            let out = tmp.path().join("t2.m4a");
            let ok = crate::proc::tool("ffmpeg")
                .args(["-hide_banner", "-nostdin", "-y", "-i"])
                .arg(&raw)
                .args(["-af", "adelay=3000:all=1", "-c:a", "aac"])
                .arg(&out)
                .output()
                .unwrap();
            assert!(ok.status.success());
            out
        };

        let mut store = EpisodeStore::open_or_create(
            &lib, "ep", "ep", Some("Show".into()), None, Some("Ep".into()), Some("es".into()), "srt",
        )
        .unwrap();
        // Two lines, one in each take's window.
        store
            .write_subtitles(
                &format!("{}{}", line(1, "00", "02", "uno"), line(2, "04", "05", "dos")),
                "srt",
            )
            .unwrap();
        store.add_take(&take1, vec![(0, 3000)], 1).unwrap();
        store.add_take(&take2, vec![(3000, 6000)], 2).unwrap();

        let out = rebuild_deliverable(&store, &lib).unwrap();
        assert_eq!(out.total_lines, 2, "both takes' lines survive the merge");
        let show_dir = lib.join("Show");
        assert!(show_dir.join("Ep.m4a").exists());
        let sidecar: Sidecar =
            serde_json::from_str(&std::fs::read_to_string(show_dir.join("Ep.sidecar.json")).unwrap())
                .unwrap();
        assert_eq!(sidecar.lang.as_deref(), Some("es"));
        assert_eq!(sidecar.lines.len(), 2);

        // Disable take 2 → only the first line remains.
        store.set_enabled("take-0002", false).unwrap();
        let out = rebuild_deliverable(&store, &lib).unwrap();
        assert_eq!(out.total_lines, 1, "disabling a take drops its lines");

        // Re-enable, then no enabled takes → explicit error.
        store.set_enabled("take-0001", false).unwrap();
        assert!(matches!(
            rebuild_deliverable(&store, &lib),
            Err(CaptureError::NoEnabledTakes)
        ));
    }
    #[test]
    fn diagnostics_preserve_real_ffmpeg_failure_after_take_cleanup() {
        if !ffmpeg_available() { return; }
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path().join("library");
        let corrupt = tmp.path().join("corrupt.m4a");
        std::fs::write(&corrupt, b"not audio").unwrap();
        let mut store = EpisodeStore::open_or_create(
            &lib, "bad", "bad", Some("Show".into()), None,
            Some("Ep".into()), Some("ja".into()), "srt",
        ).unwrap();
        store.add_take(&corrupt, vec![(0, 1000)], 1).unwrap();
        let err = rebuild_deliverable_with_origin(&store, &lib, "sync_import_request").unwrap_err();
        assert!(matches!(err, CaptureError::Ffmpeg { .. }), "{err}");
        std::fs::remove_dir_all(&store.dir).unwrap();
        let log = std::fs::read_to_string(lib.join(".diagnostics/capture.jsonl")).unwrap();
        let rows: Vec<serde_json::Value> = log.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let failed = rows.last().unwrap();
        assert_eq!(failed["event"], "rebuild_failed");
        assert_eq!(failed["stage"], "stitch_master");
        assert_eq!(failed["origin"], "sync_import_request");
        assert_eq!(failed["facts"]["error"], err.to_string());
    }

}
