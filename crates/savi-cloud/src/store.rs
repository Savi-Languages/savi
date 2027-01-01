//! The cloud's source-of-truth store.
//!
//! The event log is append-only and idempotent on the client UUID; a
//! monotonic server `seq` orders the pull stream. Derived state is never
//! stored here — it is recomputed from these events via savi-core, so this
//! trait only stores and serves raw events.
//!
//! Two implementations behind one trait:
//! - [`InMemoryStore`] — tests and local dev; no database.
//! - `PgStore` (feature `postgres`) — Supabase Postgres for deployment.

mod engagement;
mod migrations;
mod rows;
mod settings;

pub use engagement::{is_deliberate_bundle, roll_up_sessions};
use engagement::{session_is_deliberate_ambient, source_has_prefix};
#[cfg(any(feature = "postgres", test))]
use migrations::MIGRATIONS;
pub use rows::{
    is_scene_production, ApiKeyRow, ChatSessionRow, ChatTurnUpdate, ChatWrite,
    DriveTokenRow, KeyCaps, OauthStateRow, PersistedProjection,
    PlaybackPositionRow, SavedSimulation, SettingRow, ShowSimulationRow,
    SimGainRow, SnapshotSave, StreamDelta, SubtitleUploadRow,
    OAUTH_STATE_TTL_MS,
};
pub(crate) use settings::{flatten, Leaf};
use settings::{setting_row_from_leaves, top_key_of};

use crate::posters::PosterRow;
use savi_core::encounter::{ActionKind, LearningAction, TokenEncounter};
use savi_core::engagement::EngagementSession;
use savi_core::event::now_ms;
use savi_core::review::ReviewEvent;
use savi_core::sync::{EventBatch, PushResponse};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

/// Raw streams for one user + language, for Level-2 projection.
pub type Streams = (Vec<TokenEncounter>, Vec<LearningAction>, Vec<ReviewEvent>);

fn snapshot_can_replace(
    p: &PersistedProjection,
    version: i32,
    old_version: i32,
    count: i64,
    seq: i64,
    max_at: i64,
) -> bool {
    // A new projection version can change the meaning of its metadata.
    version > old_version
        || (version == old_version
            && p.folded_rows >= count
            && p.folded_through_seq >= seq
            && p.max_occurred_at_ms >= max_at)
}

mod contract;
mod dispatch;
pub use contract::Store;

pub(crate) fn is_word_correction(a: &LearningAction) -> bool {
    a.lang == "ja"
        && matches!(
            a.kind.as_str(),
            "marked_known" | "target_dismissed_known" | "mined" | "flagged"
        )
}

fn memory_retired(i: &Inner, user: &str) -> HashSet<String> {
    let active: HashSet<_> = i
        .review_jobs
        .iter()
        .filter(|((u, _), j)| {
            u == user && !matches!(j.status.as_str(), "staged" | "superseded")
        })
        .map(|(_, j)| crate::review_pipeline::content::job_source_key(j))
        .collect();
    i.review_jobs
        .iter()
        .filter(|((u, _), j)| u == user && j.status == "superseded")
        .map(|(_, j)| crate::review_pipeline::content::job_source_key(j))
        .filter(|key| !active.contains(key))
        .collect()
}

fn memory_knowledge(
    i: &Inner,
    user: &str,
    forms: &[String],
) -> Vec<crate::review_pipeline::Knowledge> {
    let mut records: Vec<_> = i
        .review_knowledge
        .iter()
        .filter(|((u, _), k)| {
            u == user
                && (forms.is_empty()
                    || k.forms.iter().any(|f| forms.contains(f)))
        })
        .map(|(_, k)| k.clone())
        .collect();
    let mut latest: HashMap<&str, &LearningAction> = HashMap::new();
    for (u, _, a) in &i.actions {
        if u != user
            || !is_word_correction(a)
            || (!forms.is_empty() && !forms.contains(&a.lemma))
        {
            continue;
        }
        let slot = latest.entry(&a.lemma).or_insert(a);
        if (a.occurred_at_ms, &a.id) > (slot.occurred_at_ms, &slot.id) {
            *slot = a;
        }
    }
    records.extend(latest.values().filter_map(|a| {
        crate::review_pipeline::word_evidence(
            &a.id,
            &a.lemma,
            a.kind.as_str(),
            a.source.as_deref(),
            a.occurred_at_ms,
        )
    }));
    records
}

// ── In-memory store ─────────────────────────────────────────────────────────

#[derive(Default)]
/// One saved fold in the in-memory store — mirrors the two Postgres tables.
struct SavedProjection {
    rows: Vec<crate::lemma_state::LemmaRow>,
    folded_through_seq: i64,
    folded_rows: i64,
    max_occurred_at_ms: i64,
    version: i32,
}

#[derive(Default)]
struct Inner {
    reading: HashMap<(String, String), crate::reading::Record>,
    reading_prepared: HashMap<(String, String), (usize, i64, bool)>,
    review_content:
        HashMap<(String, String), crate::review_pipeline::content::Manifest>,
    review_worker_seen: Option<i64>,
    review_jobs: HashMap<(String, String), crate::review_pipeline::Job>,
    review_knowledge:
        HashMap<(String, String), crate::review_pipeline::Knowledge>,
    review_bootstrapped: HashSet<String>,
    review_revisions: HashMap<String, i64>,
    review_analysis_starts: Vec<(String, String, i64)>,
    watch_context: HashMap<(String, String), (String, i64)>,
    watch_actions: HashMap<String, Vec<crate::watch_review::WatchAction>>,
    history_forms: HashMap<(String, String), HashMap<String, Option<String>>>,
    history_clears: HashMap<(String, String, String), i64>,
    history_checks:
        HashMap<(String, String, String), Vec<crate::watch_review::LineCheck>>,
    watch_review: HashMap<(String, String), crate::watch_review::WatchItem>,
    target_profiles: HashMap<String, String>,
    target_picks: HashMap<(String, String), String>,
    /// (user_id, lang) → the materialised Level-2 projection (SV-26).
    lemma_state: HashMap<(String, String), SavedProjection>,
    seq: i64,
    encounters: Vec<(String, i64, TokenEncounter)>,
    actions: Vec<(String, i64, LearningAction)>,
    sessions: Vec<(String, i64, EngagementSession)>,
    reviews: Vec<(String, i64, ReviewEvent)>,
    seen: HashSet<String>,
    /// (user_id, leaf_key) → leaf. Settings are stored decomposed into typed
    /// scalar leaves (SV-16), same as the Postgres table; reads reassemble
    /// them.
    settings: HashMap<(String, String), Leaf>,
    recall: HashMap<(String, String, i16), String>,
    /// (user_id, episode_key) → resume point.
    playback_positions: HashMap<(String, String), PlaybackPositionRow>,
    drive_tokens: HashMap<String, DriveTokenRow>,
    oauth_states: HashMap<String, OauthStateRow>,
    posters: HashMap<String, PosterRow>,
    /// (user_id, row) — SV-30 api keys.
    api_keys: Vec<(String, ApiKeyRow)>,
    chat_sessions: Vec<(String, ChatSessionRow)>,
    /// (user_id, row) — cached subtitle uploads, one per episode identity.
    subtitle_uploads: Vec<(String, SubtitleUploadRow)>,
    /// (user_id, row, genres, gains) — SV-30 simulation results.
    simulations: Vec<(String, ShowSimulationRow, Vec<String>, Vec<SimGainRow>)>,
}

/// In-memory event log — the FakeCloud semantics, production-shaped: monotonic
/// `seq`, UUID dedup, per-user isolation. Used by the test suite and as a
/// zero-dependency local backend.
#[derive(Default)]
pub struct InMemoryStore {
    inner: Mutex<Inner>,
    #[cfg(test)]
    pub(crate) fail_next_anki_read: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    pub(crate) fail_next_settings_read: std::sync::atomic::AtomicBool,
    /// Calls to [`Store::streams_since`], for tests.
    ///
    /// The warm read path's whole point is to answer "has anything changed?"
    /// WITHOUT fetching events, and that is invisible in a response body — a
    /// correct implementation that fetched everything returns exactly the same
    /// JSON. Counting the calls is what makes the guarantee observable, the
    /// same reason `DeckCache` counts folds.
    streams_since_calls: std::sync::atomic::AtomicU64,
    /// Test-only: make [`Store::streams_since`] take this long, so a test can
    /// drop a request while its fold is genuinely still running. Zero (the
    /// default) keeps every other test instant.
    stream_delay_ms: std::sync::atomic::AtomicU64,
    /// Test-only: make [`Store::streams_since`] panic, so a test can prove a
    /// panicking fold reaches the caller as an error rather than hanging it.
    panic_on_streams: std::sync::atomic::AtomicBool,
    /// Engagement rows RETURNED across the three session reads, for tests.
    ///
    /// Models the wire: on Postgres every returned row is transferred egress,
    /// and SV-49's whole point is that the gap-bridging read stops paying for
    /// rows it discards. That is invisible in a response body — a correct
    /// implementation that fetched everything returns exactly the same JSON —
    /// so the rows served are counted, the same reason `streams_since` calls
    /// are.
    session_rows_served: std::sync::atomic::AtomicU64,
    review_snapshot_reads: std::sync::atomic::AtomicU64,
    vocabulary_snapshot_reads: std::sync::atomic::AtomicU64,
    revision_reads: std::sync::atomic::AtomicU64,
}

impl InMemoryStore {
    pub fn revision_reads(&self) -> u64 {
        self.revision_reads
            .load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn review_snapshot_reads(&self) -> u64 {
        self.review_snapshot_reads
            .load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn vocabulary_snapshot_reads(&self) -> u64 {
        self.vocabulary_snapshot_reads
            .load(std::sync::atomic::Ordering::Relaxed)
    }
    /// How many times a caller fetched events to bring a fold up to date.
    pub fn streams_since_calls(&self) -> u64 {
        self.streams_since_calls
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    /// See [`Self::stream_delay_ms`]. Test-only knob, like
    /// [`Self::streams_since_calls`].
    pub fn set_stream_delay(&self, delay: std::time::Duration) {
        self.stream_delay_ms.store(
            delay.as_millis() as u64,
            std::sync::atomic::Ordering::Relaxed,
        );
    }

    /// See [`Self::panic_on_streams`]. Test-only knob.
    pub fn set_panic_on_streams(&self, panic: bool) {
        self.panic_on_streams
            .store(panic, std::sync::atomic::Ordering::Relaxed);
    }

    /// Engagement rows returned by the session reads so far. See the field.
    pub fn session_rows_served(&self) -> u64 {
        self.session_rows_served
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    /// The window/lang scan behind every session read — uncounted, so each
    /// trait method charges [`Self::session_rows_served`] for exactly the rows
    /// IT returns rather than for this shared intermediate.
    fn sessions_scan(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> Vec<EngagementSession> {
        let inner = self.inner.lock().unwrap();
        let mut out: Vec<EngagementSession> = inner
            .sessions
            .iter()
            .filter(|(u, _, s)| {
                u == user_id
                    && s.started_at_ms >= from_ms
                    && s.started_at_ms < to_ms
                    && lang.is_none_or(|l| s.lang == l)
            })
            .map(|(_, _, s)| s.clone())
            .collect();
        out.sort_by_key(|s| s.started_at_ms);
        out
    }

    fn count_served(&self, rows: usize) {
        self.session_rows_served
            .fetch_add(rows as u64, std::sync::atomic::Ordering::Relaxed);
    }
}

impl InMemoryStore {
    fn watch_review_snapshot(
        &self,
        select: Option<crate::watch_review::ReviewSelection>,
        user: &str,
        scope: Option<crate::watch_review::ReviewScope<'_>>,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        let inner = self.inner.lock().unwrap();
        let mut rows: Vec<_> = inner
            .watch_review
            .iter()
            .filter(|((u, _), i)| {
                u == user && scope.is_none_or(|s| s.matches(i))
            })
            .map(|(_, v)| v.clone())
            .collect();
        crate::watch_review::fold_actions(
            &mut rows,
            inner
                .watch_actions
                .get(user)
                .map(Vec::as_slice)
                .unwrap_or(&[]),
        );
        let retired = memory_retired(&inner, user);
        rows.retain_mut(|item| {
            let hidden = retired.contains(
                &crate::review_pipeline::content::item_source_key(item),
            );
            select
                .as_ref()
                .map_or(!hidden, |s| s.includes(item, hidden))
        });
        if select.is_some()
            || matches!(
                scope,
                Some(crate::watch_review::ReviewScope::PersonalStats(_))
            )
        {
            return Ok(rows);
        }
        let known = memory_knowledge(&inner, user, &[]);
        crate::review_pipeline::filter_known(&mut rows, &known);
        rows.sort_by(|a, b| {
            a.due_at_ms.cmp(&b.due_at_ms).then_with(|| a.id.cmp(&b.id))
        });
        Ok(rows)
    }
}

mod memory_accounts;
mod memory_chat;
mod memory_events;
mod memory_history;
mod memory_media;
mod memory_reading;
mod memory_review_content;
mod memory_review_history;
mod memory_review_jobs;
mod memory_review_knowledge;
mod memory_targets;
mod memory_watch_review;

// ── Postgres store (deployment) ─────────────────────────────────────────────

#[cfg(feature = "postgres")]
pub use pg::PgStore;

#[cfg(feature = "postgres")]
mod pg;

#[cfg(test)]
mod rollup_tests;
#[cfg(test)]
mod tests;
