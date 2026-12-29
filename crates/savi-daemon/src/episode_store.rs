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

mod artifacts;
mod deliverable;
mod library;
mod locking;
mod records;
mod takes;

pub use artifacts::delete_episode_artifacts;
pub(crate) use artifacts::{
    delete_episode_artifacts_unlocked, restore_revision_path,
    restored_subtitles_path,
};
pub use deliverable::rebuild_deliverable;
use library::{assign_library_id, split_library_id};
pub use library::{store_index, StoreMeta};
use locking::library_id_key;
pub(crate) use locking::{library_id_lock, recording_lock};
pub use locking::{store_lock, PendingFinish, StoreGuard, StoreLock};
pub use records::TakeRecord;
use records::{episodes_root, EpisodeRecord, RECORD_FILE};
pub use takes::{plan_take_stitch, reconstruct_media_true, TakeLayer};

use std::collections::{HashMap, HashSet};

use std::io::ErrorKind;

use std::path::{Path, PathBuf};

use std::sync::{Arc, Condvar, Mutex, OnceLock};

use std::time::{SystemTime, UNIX_EPOCH};

use crate::condense::{self, CondenseOutput, Sidecar};

use crate::capture::{
    merge_ranges, sanitize, stitch_to_wav, subtract_interval, CaptureError,
    StitchStep,
};

/// Milliseconds since the Unix epoch (capture finish time). `0` if the clock
/// is somehow before the epoch — only ever used as a display timestamp.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ── Store serialization ──────────────────────────────────────────────────

/// A durable per-episode store. Mutations persist `episode.json` atomically.
pub struct EpisodeStore {
    dir: PathBuf, // <library>/.episodes/<captureId>
    record: EpisodeRecord,
}

impl EpisodeStore {
    /// Open the store for `capture_id`, or `None` if it doesn't exist yet.
    pub fn open(
        library_dir: &Path,
        capture_id: &str,
    ) -> Result<Option<EpisodeStore>, CaptureError> {
        let dir = episodes_root(library_dir).join(capture_id);
        match std::fs::read_to_string(dir.join(RECORD_FILE)) {
            Ok(raw) => Ok(Some(EpisodeStore {
                dir,
                record: serde_json::from_str(&raw)?,
            })),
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

        loop {
            let library_id = assign_library_id(
                library_dir,
                capture_id,
                show.as_deref(),
                title.as_deref(),
            )?;
            let reservation = library_id_lock(library_dir, &library_id);
            let _reserved = reservation.lock();
            // A restore or another capture may have claimed the path after
            // the scan. Publish the record before releasing the reservation.
            if assign_library_id(
                library_dir,
                capture_id,
                show.as_deref(),
                title.as_deref(),
            )? != library_id
            {
                continue;
            }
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
                sync_owner: None,
                sync_generation: Some(uuid::Uuid::new_v4().to_string()),
                next_take_seq: 1,
            };
            let store = EpisodeStore {
                dir: episodes_root(library_dir).join(capture_id),
                record,
            };
            store.persist()?;
            return Ok(store);
        }
    }

    /// Propagate the latest-read show name to every sibling store of the same
    /// show. Display names are localized and drift with the streaming
    /// profile's UI language ("Go! Live Your Way" → "Go! Vive a tu Manera");
    /// the newest capture's verbatim name wins everywhere so one library never
    /// mixes naming eras. Keyed strictly on the STABLE `show_id` — name-only
    /// episodes can't be updated safely (two shows can share a display name).
    /// Returns how many records were rewritten.
    pub fn refresh_show_name(
        library_dir: &Path,
        show_id: &str,
        show: &str,
    ) -> usize {
        let entries = match std::fs::read_dir(episodes_root(library_dir)) {
            Ok(e) => e,
            Err(_) => return 0,
        };
        let mut updated = 0;
        for entry in entries.flatten() {
            let Ok(raw) =
                std::fs::read_to_string(entry.path().join(RECORD_FILE))
            else {
                continue;
            };
            let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw) else {
                continue;
            };
            if record.show_id.as_deref() != Some(show_id)
                || record.show.as_deref() == Some(show)
            {
                continue;
            }
            let capture_id = record.capture_id;
            let lock = store_lock(&capture_id);
            let _serialized = lock.lock();
            let Ok(Some(mut store)) =
                EpisodeStore::open(library_dir, &capture_id)
            else {
                continue;
            };
            if store.record.show_id.as_deref() != Some(show_id)
                || store.record.show.as_deref() == Some(show)
            {
                continue;
            }
            store.record.show = Some(show.to_string());
            if store.persist().is_ok() {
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
        let id_key = library_id_key(library_id);
        let entries = match std::fs::read_dir(episodes_root(library_dir)) {
            Ok(e) => e,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(raw) = std::fs::read_to_string(path.join(RECORD_FILE)) {
                if let Ok(record) = serde_json::from_str::<EpisodeRecord>(&raw)
                {
                    if library_id_key(&record.library_id) == id_key {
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
        self.dir
            .join(format!("subtitles.{}", self.record.subtitles_format))
    }

    pub(crate) fn has_alternate_subtitles(&self) -> Result<bool, CaptureError> {
        let current = self.subtitles_path();
        for entry in std::fs::read_dir(&self.dir)? {
            let entry = entry?;
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with("subtitles.")
                && entry.path() != current
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Read one take's metadata. Errors if the take id is unknown.
    pub fn take(&self, take_id: &str) -> Result<TakeRecord, CaptureError> {
        let raw = std::fs::read_to_string(self.take_record_path(take_id))
            .map_err(|_| CaptureError::UnknownTake(take_id.to_string()))?;
        Ok(serde_json::from_str(&raw)?)
    }

    /// All takes in priority order.
    pub fn takes(&self) -> Result<Vec<TakeRecord>, CaptureError> {
        self.record
            .take_order
            .iter()
            .map(|id| self.take(id))
            .collect()
    }

    pub fn write_subtitles(
        &self,
        content: &str,
        format: &str,
    ) -> Result<(), CaptureError> {
        std::fs::create_dir_all(&self.dir)?;
        std::fs::write(self.dir.join(format!("subtitles.{format}")), content)?;
        Ok(())
    }

    pub(crate) fn sync_revision(&self) -> (Option<&str>, u64) {
        (
            self.record.sync_generation.as_deref(),
            self.record.next_take_seq,
        )
    }

    pub(crate) fn sync_owner(&self) -> Option<&str> {
        self.record.sync_owner.as_deref()
    }

    pub(crate) fn may_sync_to(&self, owner: &str) -> bool {
        self.sync_owner() == Some(owner)
    }

    pub(crate) fn add_captured_take(
        &mut self,
        audio_src: &Path,
        covered: Vec<(i64, i64)>,
        created_at_ms: i64,
        owner: Option<&str>,
    ) -> Result<String, CaptureError> {
        // Existing unidentified audio, or a mix of recordings from different
        // accounts, stays local. Never adopt it on a new capture or sync.
        if self.record.next_take_seq == 1 && self.record.take_order.is_empty() {
            self.record.sync_owner = owner.map(str::to_owned);
        } else if self.record.sync_owner.as_deref() != owner {
            self.record.sync_owner = None;
        }
        self.add_take_inner(audio_src, covered, created_at_ms, None)
    }

    /// Publish the file before switching readers to its format.
    /// The caller holds the episode store lock.
    pub(crate) fn publish_subtitles(
        &mut self,
        content: &str,
        format: &str,
    ) -> Result<(), CaptureError> {
        self.write_subtitles(content, format)?;
        if self.record.subtitles_format != format {
            self.record.subtitles_format = format.to_owned();
            self.persist()?;
        }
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
        self.add_take_inner(
            audio_src,
            covered,
            created_at_ms,
            Some(source_md5.to_string()),
        )
    }

    /// True when a take was already imported from remote audio with this MD5.
    pub fn has_import(&self, source_md5: &str) -> Result<bool, CaptureError> {
        Ok(self
            .takes()?
            .iter()
            .any(|t| t.source_md5.as_deref() == Some(source_md5)))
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
        std::fs::write(
            take_dir.join("take.json"),
            serde_json::to_string_pretty(&record)?,
        )?;

        self.record.take_order.push(take_id.clone());
        self.record.next_take_seq += 1;
        self.persist()?;
        Ok(take_id)
    }

    /// Enable/disable a take (disabled takes are excluded from the rebuild).
    pub fn set_enabled(
        &mut self,
        take_id: &str,
        enabled: bool,
    ) -> Result<(), CaptureError> {
        let mut record = self.take(take_id)?;
        record.enabled = enabled;
        std::fs::write(
            self.take_record_path(take_id),
            serde_json::to_string_pretty(&record)?,
        )?;
        Ok(())
    }

    /// Set the priority order. `new_order` must be a permutation of the
    /// existing take ids (no adds/drops).
    pub fn set_order(
        &mut self,
        new_order: Vec<String>,
    ) -> Result<(), CaptureError> {
        let current: HashSet<&String> = self.record.take_order.iter().collect();
        let next: HashSet<&String> = new_order.iter().collect();
        if next.len() != new_order.len() || current != next {
            return Err(CaptureError::UnknownTake(
                "order must be a permutation of the existing take ids"
                    .to_string(),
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

#[cfg(test)]
mod tests;
