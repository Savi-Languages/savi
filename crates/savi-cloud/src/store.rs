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

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use async_trait::async_trait;
use savi_core::encounter::{ActionKind, LearningAction, TokenEncounter};
use savi_core::engagement::EngagementSession;
use savi_core::event::now_ms;
use savi_core::review::ReviewEvent;
use savi_core::sync::{EventBatch, PushResponse};

use crate::posters::PosterRow;
use serde::Serialize;

/// Raw streams for one user + language, for Level-2 projection.
pub type Streams = (Vec<TokenEncounter>, Vec<LearningAction>, Vec<ReviewEvent>);

/// Collapse sessions to one synthetic row per `(bucket, kind, source)`, summing
/// the additive fields. The reference implementation of the grouping the
/// Postgres store pushes into SQL — and what the in-memory store uses directly,
/// so the two backends cannot disagree about the shape.
///
/// `speaking_ms` / `spoken_token_count` stay both-or-neither: `sanitize` drops
/// a lone half, and downstream code relies on that. A group contributes speech
/// only if at least one member had it.
pub fn roll_up_sessions(
    sessions: &[EngagementSession],
    bucket_ms: i64,
) -> Vec<EngagementSession> {
    use std::collections::BTreeMap;
    let mut groups: BTreeMap<(i64, String, Option<String>), EngagementSession> =
        BTreeMap::new();
    for s in sessions {
        let bucket = s.started_at_ms.div_euclid(bucket_ms) * bucket_ms;
        let key = (bucket, format!("{:?}", s.kind), s.source.clone());
        match groups.get_mut(&key) {
            Some(acc) => {
                acc.engaged_ms += s.engaged_ms;
                // Keep the widest span the group covers; nothing reads it in
                // the stats projection, but a truthful row beats a stale one.
                acc.ended_at_ms = acc.ended_at_ms.max(s.ended_at_ms);
                if let (Some(ms), Some(tok)) =
                    (s.speaking_ms, s.spoken_token_count)
                {
                    acc.speaking_ms = Some(acc.speaking_ms.unwrap_or(0) + ms);
                    acc.spoken_token_count =
                        Some(acc.spoken_token_count.unwrap_or(0) + tok);
                }
            }
            None => {
                let mut acc = s.clone();
                // Pin to the bucket start so `bucket_over` lands it in exactly
                // the bucket it was grouped under.
                acc.started_at_ms = bucket;
                // Fields that do NOT aggregate are cleared rather than
                // inherited from whichever member happened to be first. A
                // group can span sessions recorded in different timezones and
                // gloss modes, so carrying one member's value would be
                // arbitrary — and the Postgres path, which rebuilds rows from
                // the grouped columns, cannot carry them at all. Clearing both
                // keeps the two backends identical instead of accidentally
                // divergent on a field nothing currently reads.
                acc.tz_offset_min = 0;
                acc.gloss_mode = None;
                groups.insert(key, acc);
            }
        }
    }
    groups.into_values().collect()
}

/// A prefix match — but against the app's REAL reverse-DNS id. An iPad app
/// running on Apple silicon carries a `maccatalyst.` wrapper
/// (`maccatalyst.com.rosettastone.totale.companionhd`), and the stats UI's
/// pretty-printer happens to hide that wrapper — so the user reads
/// "…Rosettastone Totale Companionhd", lists `com.rosettastone` exactly as the
/// settings help suggests, and the raw prefix test silently never matched.
///
/// Lives here rather than in `routes` because it is ALSO the reference
/// semantics for [`Store::deliberate_ambient_sessions`] — the SQL that filter
/// pushes into Postgres mirrors this function, and keeping them in one module
/// is what keeps them one rule.
pub fn is_deliberate_bundle(bundle: &str, deliberate: &[String]) -> bool {
    let unwrapped = bundle.strip_prefix("maccatalyst.").unwrap_or(bundle);
    deliberate.iter().any(|app| {
        bundle.starts_with(app.as_str()) || unwrapped.starts_with(app.as_str())
    })
}

/// The `source` prefix test behind
/// [`Store::sessions_rolled_up_by_source_prefix`] — case-sensitive, like the
/// SQL's `starts_with`. A session with no source never matches.
fn source_has_prefix(s: &EngagementSession, prefix: &str) -> bool {
    s.source
        .as_deref()
        .is_some_and(|source| source.starts_with(prefix))
}

/// Row predicate for [`Store::deliberate_ambient_sessions`]: an `ambient:`
/// source whose bundle matches one of the (already-lowercased) deliberate
/// apps. Deliberately says nothing about `kind` — see the trait method's doc.
fn session_is_deliberate_ambient(
    s: &EngagementSession,
    bundles: &[String],
) -> bool {
    s.source
        .as_deref()
        .and_then(|src| src.strip_prefix("ambient:"))
        .is_some_and(|bundle| {
            is_deliberate_bundle(&bundle.to_ascii_lowercase(), bundles)
        })
}

/// A folded Level-2 projection as it crosses the store boundary (SV-26) —
/// the per-lemma rows plus the watermark that says how far the log they were
/// folded from extends.
pub struct PersistedProjection {
    pub rows: Vec<crate::lemma_state::LemmaRow>,
    pub folded_through_seq: i64,
    pub folded_rows: i64,
    pub max_occurred_at_ms: i64,
}

/// A concurrent or older publisher may safely lose without a storage failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapshotSave {
    Saved,
    Superseded,
}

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

/// The tail of a user+language's event log, for the SV-26 delta fold.
pub struct StreamDelta {
    /// Only the events above the caller's watermark.
    pub streams: Streams,
    /// Highest `seq` among them — the caller's next watermark. Equals the
    /// requested `after_seq` when nothing is new.
    pub max_seq: i64,
    /// TOTAL events for this user+language, all three tables, ignoring the
    /// watermark.
    ///
    /// This is what makes a `seq` watermark safe. `seq` comes from `nextval`
    /// at INSERT time, but a transaction holding a LOWER seq can COMMIT after
    /// a higher one — so "everything above the watermark" can miss a row
    /// permanently, and no amount of re-scanning would ever find it again.
    /// Gap detection can't help either: `events_seq` is global across users,
    /// so one user's seqs are legitimately sparse.
    ///
    /// Comparing counts catches it regardless of cause: if
    /// `already_folded + returned != total`, some row was skipped and the
    /// caller rebuilds from scratch instead of quietly serving a deck that is
    /// missing events.
    pub total_rows: i64,
}

/// One setting as seen by the HTTP layer (the reassembled object + LWW meta).
/// The wire shape is unchanged; the STORAGE is decomposed into typed scalar
/// rows (SV-16 chore) — see the `settings` table doc and `flatten`/`reassemble`
/// below.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingRow {
    pub value: serde_json::Value,
    pub version: i64,
    pub updated_at_ms: i64,
}

/// Where the user left one re-listen episode (SV-59 follow-up). Mutable,
/// last-write-wins like settings — a resume point is a "where am I" fact, not
/// learning history, so it is deliberately NOT an event. Keyed by the episode's
/// durable identity (capture id, or `ingest:<path>`), never by title or text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackPositionRow {
    /// Playback offset in ms. `0` = finished / start fresh (a tombstone, so a
    /// finish on one device beats an older mid-episode position on another).
    pub position_ms: i64,
    /// The episode length the client saw when it saved — lets a reader ignore
    /// a position past the end of a since-re-condensed (shorter) episode.
    pub duration_ms: Option<i64>,
    /// Client clock; the LWW tiebreaker (ties accept, as settings do).
    pub updated_at_ms: i64,
}

// ── Settings decomposition (SV-16: no raw JSON persisted) ────────────────────
//
// A setting value is stored NOT as one JSON blob but as one row per scalar
// leaf: `key` is the flattened dotted path (`audioSync.enabled`), `value` the
// scalar as text, `value_type` its JSON type. On read the leaves reassemble
// into the original nested value, so the `/v2/settings` contract is unchanged.

/// A stored leaf: dotted key + typed scalar + LWW meta. All leaves of one
/// top-level key share a `version` and `updated_at_ms` (they are written
/// atomically).
#[derive(Debug, Clone)]
pub(crate) struct Leaf {
    pub key: String,
    pub value: String,
    pub value_type: String,
    pub version: i64,
    pub updated_at_ms: i64,
}

/// Flatten a setting value into `(dotted_key, scalar_text, type)` leaves. A
/// scalar yields one leaf keyed exactly `top_key`; an object recurses with
/// dotted keys. Arrays are rejected — settings are objects of scalars.
pub(crate) fn flatten(
    top_key: &str,
    value: &serde_json::Value,
) -> Result<Vec<(String, String, &'static str)>, String> {
    let mut out = Vec::new();
    flatten_into(top_key, value, &mut out)?;
    Ok(out)
}

fn flatten_into(
    key: &str,
    value: &serde_json::Value,
    out: &mut Vec<(String, String, &'static str)>,
) -> Result<(), String> {
    use serde_json::Value;
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                flatten_into(&format!("{key}.{k}"), v, out)?;
            }
            Ok(())
        }
        Value::Bool(b) => {
            out.push((key.to_string(), b.to_string(), "bool"));
            Ok(())
        }
        Value::Number(n) => {
            out.push((key.to_string(), n.to_string(), "number"));
            Ok(())
        }
        Value::String(s) => {
            out.push((key.to_string(), s.clone(), "string"));
            Ok(())
        }
        Value::Null => {
            out.push((key.to_string(), String::new(), "null"));
            Ok(())
        }
        Value::Array(_) => Err("settings values cannot contain arrays".into()),
    }
}

/// Rebuild a typed scalar leaf back into a JSON value.
fn leaf_to_json(value: &str, value_type: &str) -> serde_json::Value {
    use serde_json::Value;
    match value_type {
        "bool" => Value::Bool(value == "true"),
        "number" => value
            .parse::<i64>()
            .map(Value::from)
            .or_else(|_| value.parse::<f64>().map(Value::from))
            .unwrap_or(Value::Null),
        "string" => Value::String(value.to_string()),
        _ => Value::Null, // "null" and any unknown tag
    }
}

fn insert_path(
    map: &mut serde_json::Map<String, serde_json::Value>,
    path: &str,
    value: serde_json::Value,
) {
    match path.split_once('.') {
        None => {
            map.insert(path.to_string(), value);
        }
        Some((head, rest)) => {
            let entry = map.entry(head.to_string()).or_insert_with(|| {
                serde_json::Value::Object(Default::default())
            });
            if let serde_json::Value::Object(child) = entry {
                insert_path(child, rest, value);
            }
        }
    }
}

/// Reassemble the leaves of ONE top-level key into its nested value. A single
/// leaf keyed exactly `top_key` is a scalar; otherwise dotted keys build
/// objects.
fn reassemble(top_key: &str, leaves: &[Leaf]) -> serde_json::Value {
    if leaves.len() == 1 && leaves[0].key == top_key {
        return leaf_to_json(&leaves[0].value, &leaves[0].value_type);
    }
    let prefix = format!("{top_key}.");
    let mut root = serde_json::Map::new();
    for leaf in leaves {
        let path = leaf.key.strip_prefix(&prefix).unwrap_or(&leaf.key);
        insert_path(
            &mut root,
            path,
            leaf_to_json(&leaf.value, &leaf.value_type),
        );
    }
    serde_json::Value::Object(root)
}

/// Build the returned `SettingRow` from a top-level key's current leaves. Empty
/// leaves (an empty object was stored) reassemble to `{}`; `fallback_*` seed
/// the meta so a just-applied empty write still reports a sane
/// version/timestamp.
fn setting_row_from_leaves(
    top_key: &str,
    leaves: &[Leaf],
    fallback_version: i64,
    fallback_ts: i64,
) -> SettingRow {
    SettingRow {
        value: reassemble(top_key, leaves),
        version: leaves
            .iter()
            .map(|l| l.version)
            .max()
            .unwrap_or(fallback_version),
        updated_at_ms: leaves
            .iter()
            .map(|l| l.updated_at_ms)
            .max()
            .unwrap_or(fallback_ts),
    }
}

/// The top-level key a leaf belongs to (`audioSync.enabled` → `audioSync`).
fn top_key_of(leaf_key: &str) -> &str {
    leaf_key.split('.').next().unwrap_or(leaf_key)
}

/// One row of `drive_tokens` — the SEALED Google refresh token (see
/// `crypto::seal`; the store never sees plaintext) plus bookkeeping.
#[derive(Debug, Clone)]
pub struct DriveTokenRow {
    pub refresh_token_enc: Vec<u8>,
    /// The linked Google account, shown to the user at confirm time so a
    /// foreign account (planted via an attacker-completed callback) is
    /// visible before anything uploads.
    pub google_email: Option<String>,
    /// False until the signed-in app confirms the link (`/v2/drive/confirm`).
    /// Unconfirmed rows never mint access tokens.
    pub confirmed: bool,
    pub scope: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// One row of `drive_oauth_states` — the single-use CSRF/PKCE binding for an
/// in-flight OAuth dance.
#[derive(Debug, Clone)]
pub struct OauthStateRow {
    pub user_id: String,
    pub pkce_verifier: String,
    pub created_at_ms: i64,
}

/// OAuth states older than this are dead: expired on take, swept on put.
pub const OAUTH_STATE_TTL_MS: i64 = 10 * 60 * 1000;

/// One row of `api_keys` — a USER-supplied third-party key (SV-30;
/// OpenSubtitles and, since SV-10, the user's own LLM provider keys).
///
/// OpenSubtitles rows are stored plaintext by design: the key is the user's own
/// consumer credential and is handed back to their own clients verbatim (the
/// extension's subtitle fallback consumes it). LLM rows are NOT — see
/// [`Self::sealed`]. Neither is anything like Savi's own provider keys, which
/// are env-only and never leave the server.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiKeyRow {
    pub id: String,
    /// The integration axis (`"opensubtitles"`, `"anthropic"`, …) — a new
    /// integration is a new value, not a schema change.
    pub provider: String,
    /// The credential. Raw when [`Self::sealed`] is false; base64 of an
    /// AES-256-GCM blob when it is true.
    pub key_value: String,
    pub label: Option<String>,
    /// 0 = usable; otherwise skip until this UTC instant (quota reset).
    pub exhausted_until_ms: i64,
    pub created_at_ms: i64,
    /// Which model to spend this key on; `None` = savi's default for the
    /// provider (SV-10). On the row, not in settings: it is a property of the
    /// key, and the chain is built on the `/v2/gloss` hot path where a second
    /// table lookup would double the per-call cost.
    pub model: Option<String>,
    /// `key_value` is ciphertext, not the key (SV-10). True for LLM providers,
    /// whose value only the cloud ever needs — it calls the provider itself, so
    /// nothing is served by handing the raw key back to a client. Sealed with
    /// `crypto::seal_with_aad` under `SAVI_KEY_SEAL_SECRET`, AAD-bound to
    /// `user_id|provider|id` so a blob cannot be relocated to another row.
    pub sealed: bool,
}

/// How many provider keys one user may hold.
#[derive(Debug, Clone, Copy)]
pub struct KeyCaps {
    pub per_provider: usize,
    pub total: usize,
}

impl KeyCaps {
    /// No limit — for seeding tests, never a handler.
    pub const NONE: KeyCaps = KeyCaps {
        per_provider: usize::MAX,
        total: usize::MAX,
    };
}

/// What appending one turn changes on a saved scene's row.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatTurnUpdate {
    pub covered_lemmas: String,
    pub turn_count: i32,
    pub outcome: Option<String>,
    /// `seq + 1` of the turn appended; the row keeps the greater.
    pub part_count: i32,
    pub ended_at_ms: Option<i64>,
    pub updated_at_ms: i64,
}

/// One row of `chat_sessions` — a saved scene's metadata (SV-10).
///
/// The transcript is NOT here: it lives in object storage under
/// [`Self::object_key`]. This row is what the resume list reads, so it holds
/// only what a list shows plus enough to reopen the scene.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatSessionRow {
    pub id: String,
    pub lang: String,
    pub title: String,
    pub goal: String,
    /// Comma-joined lemmas the scene planned for.
    pub target_lemmas: String,
    /// Comma-joined lemmas that actually surfaced.
    pub covered_lemmas: String,
    pub turn_count: i32,
    /// `None` while the scene is still in play.
    pub outcome: Option<String>,
    /// Where the scene's HEAD object lives (the brief and its opening lines).
    ///
    /// Rows written before SV-10's append change point at a single object
    /// holding the whole transcript, and carry `part_count = 0` — so the same
    /// read path serves both without a backfill.
    pub object_key: String,
    /// How many per-turn objects sit beside the head under the scene's prefix.
    ///
    /// The transcript is appended a turn at a time rather than rewritten, so a
    /// save is constant-size however long the scene runs. This is the only
    /// thing that says how many parts to read back; there is deliberately no
    /// listing in `ObjectStore`.
    pub part_count: i32,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub updated_at_ms: i64,
    /// Set when the learner deleted the scene; the row is then a TOMBSTONE.
    ///
    /// A delete used to drop the row, and that is what made it racy: an
    /// append or head write in flight could land a part after the delete had
    /// snapshotted `part_count`, or recreate the row outright, and the
    /// conversation was orphaned in the bucket with nothing pointing at it.
    /// The tombstone is the marker every writer checks atomically, so a write
    /// either landed before it (and the delete's re-read sees it) or is
    /// refused (and the writer removes what it just put). Its text — title,
    /// goal, lemmas — is wiped when it is set; what stays is bookkeeping.
    pub deleted_at_ms: Option<i64>,
}

/// What a conditional write to a saved scene did.
#[derive(Debug, Clone, PartialEq)]
pub enum ChatWrite<T> {
    Done(T),
    /// The scene is a tombstone; nothing was written.
    Deleted,
    /// There is no such scene; nothing was written.
    Missing,
}

/// One row of `subtitle_uploads` — a user-uploaded subtitle file cached under
/// its episode identity (SV-30 follow-up). Raw content by design: re-runs
/// re-parse with the current analyzer, so lemmatization improvements
/// propagate. OpenSubtitles downloads are never cached here.
#[derive(Debug, Clone, PartialEq)]
pub struct SubtitleUploadRow {
    pub lang: String,
    pub tmdb_id: i64,
    pub season_number: i32,
    pub episode_number: i32,
    pub file_name: Option<String>,
    pub content: String,
    pub created_at_ms: i64,
}

/// A stored simulation as it is read back: the row, its target lemmas,
/// and the per-word gains. Named so the signatures that return it fit.
pub type SavedSimulation =
    Option<(ShowSimulationRow, Vec<String>, Vec<SimGainRow>)>;

/// One row of `show_simulations` — a persisted show-selector result (SV-30).
/// Derived, deletable, replaced on re-run; never an event stream.
#[derive(Debug, Clone, PartialEq)]
pub struct ShowSimulationRow {
    pub id: String,
    pub lang: String,
    pub tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48). Part of the identity: a film and a
    /// series can share a TMDB id without colliding.
    pub media_type: String,
    /// `None` for a film, which has no season. `Some` for every row
    /// simulated before SV-48 (all `"tv"`, backfilled by migration 0020).
    pub season_number: Option<i32>,
    pub title: String,
    pub poster_url: Option<String>,
    pub rating: Option<f64>,
    pub episode_count: i32,
    pub total_runtime_minutes: f64,
    pub known_ratio: f64,
    pub gain_per_hour: f64,
    pub gained_count: i32,
    /// Corpus lemmas the show introduces (no prior card) — the
    /// pipeline-entry count beside the matured `gained_count`.
    pub seeded_count: i32,
    pub words_per_minute: f64,
    pub speaking_ms: i64,
    pub token_count: i64,
    pub reviews_per_day: f64,
    pub view_minutes_per_day: f64,
    /// Whether the simulated watching had inline glossing on — displayed on
    /// the watchlist row because it changes how `known_ratio` reads.
    pub watch_glossed: bool,
    pub sim_days: i32,
    pub created_at_ms: i64,
}

/// One gained lemma of a simulation (`show_simulation_gains`).
#[derive(Debug, Clone, PartialEq)]
pub struct SimGainRow {
    pub lemma: String,
    pub end_stability_days: f64,
    /// Frequency band snapshot (1-based, 1000-rank bands); None = off-list, or
    /// a language with no frequency data. Detail reads refresh this derived
    /// field from the current list so historical rows stay coherent.
    pub band: Option<i32>,
    pub supersense: Option<String>,
}

/// Sources that mean "the learner said this themselves in a scene" (SV-10).
///
/// One definition, used by the in-memory store and mirrored by the SQL
/// `LIKE`s, so the two backends cannot drift on what counts as practice.
pub fn is_scene_production(source: &str) -> bool {
    source.starts_with("chat:spoken:") || source.starts_with("chat:echo:")
}

#[async_trait]
pub trait Store: Send + Sync {
    async fn reading_list(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::reading::Summary>>;
    async fn reading_get(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<Option<crate::reading::Record>>;
    async fn reading_create(
        &self,
        user: &str,
        record: crate::reading::Record,
    ) -> anyhow::Result<(crate::reading::Record, bool)>;
    async fn reading_update(
        &self,
        user: &str,
        id: &str,
        version: i64,
        progress: crate::reading::Progress,
    ) -> anyhow::Result<Option<crate::reading::Record>>;
    async fn reading_summary(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<Option<crate::reading::Summary>> {
        Ok(self.reading_get(user, id).await?.map(|r| r.summary()))
    }

    async fn reading_checkpoint(
        &self,
        user: &str,
        prior: crate::reading::Summary,
        progress: crate::reading::Progress,
    ) -> anyhow::Result<Option<crate::reading::Summary>> {
        Ok(self
            .reading_update(user, &prior.id, prior.version, progress)
            .await?
            .map(|r| r.summary()))
    }
    async fn review_recent(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<serde_json::Value>>;
    async fn review_reconcile(
        &self,
        job: &crate::review_pipeline::Job,
    ) -> anyhow::Result<()>;
    async fn review_provider_run(
        &self,
        job: &crate::review_pipeline::Job,
        run: crate::review_pipeline::brainbase::Run,
    ) -> anyhow::Result<bool>;
    async fn review_revision(&self, user: &str) -> anyhow::Result<i64>;
    /// A fixed-size calibration sample; never load the full vocabulary per cue.
    async fn review_profile(
        &self,
        user: &str,
    ) -> anyhow::Result<serde_json::Value>;
    async fn review_all_knowledge(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>>;
    async fn review_ingest_reading(&self, now: i64) -> anyhow::Result<bool>;
    /// Cheap revision for conditional Review reads, independent of worker
    /// progress.
    async fn review_view_revision(&self, user: &str) -> anyhow::Result<String>;
    async fn review_progress(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<serde_json::Value>>;
    async fn review_imported(&self, user: &str) -> anyhow::Result<bool>;
    async fn review_retry_failed(&self, user: &str) -> anyhow::Result<u64>;
    async fn review_retry(&self, user: &str, id: &str) -> anyhow::Result<bool>;
    async fn review_enqueue(
        &self,
        job: crate::review_pipeline::Job,
    ) -> anyhow::Result<String>;
    async fn review_reserve_analysis(
        &self,
        job: &crate::review_pipeline::Job,
        now: i64,
        account_limit: i64,
        global_limit: i64,
    ) -> anyhow::Result<bool>;
    async fn review_cue_job(
        &self,
        user: &str,
        cue: &crate::review_pipeline::Job,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
    async fn review_job(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
    async fn review_claim(
        &self,
        now: i64,
        lease_ms: i64,
        interested_only: bool,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
    async fn review_finish(
        &self,
        job: &crate::review_pipeline::Job,
        analysis: Option<crate::review_pipeline::Analysis>,
        error: Option<String>,
        now: i64,
    ) -> anyhow::Result<bool>;
    async fn review_worker_heartbeat(&self, now: i64) -> anyhow::Result<()>;
    async fn review_commit_content(
        &self,
        user: &str,
        commit: &crate::review_pipeline::content::ContentCommit,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>;
    async fn review_content(
        &self,
        user: &str,
        source: &str,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>;
    async fn review_worker_seen(&self) -> anyhow::Result<Option<i64>>;
    async fn review_knowledge(
        &self,
        user: &str,
        forms: &[String],
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>>;
    async fn review_import(
        &self,
        user: &str,
        records: Vec<crate::review_pipeline::Knowledge>,
    ) -> anyhow::Result<bool>;
    async fn review_publish(
        &self,
        user: &str,
        id: &str,
        now: i64,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;

    async fn watch_context_get(
        &self,
        user: &str,
        key: &str,
    ) -> anyhow::Result<Option<String>>;
    async fn watch_context_put(
        &self,
        user: &str,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()>;
    /// Save only if the row still matches what the generator read.
    /// None expects an absent row. A concurrent change returns false.
    async fn watch_context_compare_and_set(
        &self,
        user: &str,
        key: &str,
        previous: Option<&str>,
        payload: &str,
    ) -> anyhow::Result<bool>;
    async fn watch_context_existing_keys(
        &self,
        user: &str,
        keys: &[String],
    ) -> anyhow::Result<HashSet<String>>;
    async fn watch_context_recent(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<String>>;
    async fn watch_review_browse(
        &self,
        user: &str,
        query: &crate::watch_shelf::BrowseQuery,
        now: i64,
    ) -> anyhow::Result<crate::watch_shelf::Page> {
        Ok(query.in_memory(self.watch_review_list(user).await?, now))
    }
    async fn saved_review_items(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        let mut items = self.watch_review_list(user).await?;
        items.retain(crate::watch_review::is_saved);
        Ok(items)
    }
    async fn watch_review_list(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
    async fn watch_review_scoped(
        &self,
        user: &str,
        scope: crate::watch_review::ReviewScope<'_>,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
    async fn watch_review_is_bookmark(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<bool>;
    async fn watch_review_untimed_candidates(
        &self,
        user: &str,
        lang: &str,
        episode: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
    async fn watch_review_save(
        &self,
        user: &str,
        item: crate::watch_review::WatchItem,
    ) -> anyhow::Result<crate::watch_review::WatchItem>;
    async fn watch_review_action(
        &self,
        user: &str,
        action: crate::watch_review::WatchAction,
        daily_limit: usize,
    ) -> anyhow::Result<Option<crate::watch_review::WatchItem>>;

    /// Rebuildable public-provider profile and per-account target snapshot
    /// caches. Show-scoped attention decisions, ordered by event time then
    /// UUID.
    async fn target_feedback(
        &self,
        user: &str,
        lang: &str,
        tmdb: i64,
    ) -> anyhow::Result<Vec<LearningAction>>;
    async fn target_season_profiles(
        &self,
        prefix: &str,
    ) -> anyhow::Result<Vec<(String, String)>>;
    async fn target_profile_get(
        &self,
        key: &str,
    ) -> anyhow::Result<Option<String>>;
    async fn target_profile_put(
        &self,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()>;
    async fn target_pick_get(
        &self,
        user: &str,
        key: &str,
    ) -> anyhow::Result<Option<String>>;
    async fn target_pick_put(
        &self,
        user: &str,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()>;

    /// Ingest a batch for a user. Idempotent on the client UUID; assigns a
    /// monotonic server `seq` to each newly stored row.
    async fn ingest(
        &self,
        user_id: &str,
        batch: EventBatch,
    ) -> anyhow::Result<PushResponse>;

    /// Exact hits plus a bounded set of recent surfaces for analysis.
    async fn word_history(
        &self,
        user: &str,
        lang: &str,
        term: &str,
    ) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)>;

    /// Raw encounter + action streams for one user + language.
    async fn streams(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Streams>;

    /// Events for this user+language ABOVE `after_seq`, for the SV-26 delta
    /// fold — plus the two numbers that let the caller decide whether a delta
    /// is safe at all. See [`StreamDelta`].
    async fn streams_since(
        &self,
        user_id: &str,
        lang: &str,
        after_seq: i64,
    ) -> anyhow::Result<StreamDelta>;

    /// "Has anything changed?" asked DIRECTLY: `(highest seq, total rows)` for
    /// this user+language, in ONE round trip transferring two numbers.
    ///
    /// `None` for the seq when the user has no events in this language at all —
    /// distinct from seq 0, which is a real row.
    ///
    /// Exists because that question dominated the warm read path. A cached fold
    /// still has to be checked against the log — with several Cloud Run
    /// instances, memory alone cannot know whether a sibling ingested something
    /// — and [`Self::streams_since`] answered it by fetching every new event
    /// plus a three-table `COUNT(*)`: five sequential round trips to discover
    /// that nothing had happened. Measured at ~1.9s on a 299ms-RTT link, all of
    /// it latency, none of it data.
    ///
    /// The common case is "nothing new", so ask that first and fetch only when
    /// the answer is yes.
    async fn event_watermark(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<(Option<i64>, i64)>;

    /// The DISTINCT lemmas this user graded at or after `since_ms`, in one
    /// language — half of "words reviewed today", where the caller says when
    /// today began.
    ///
    /// Distinct rather than a row count because relearning re-shows a lapsed
    /// word later in the same session; counting the rows would tell someone
    /// they reviewed 40 words when they cleared 25, which is the same
    /// inflation `Deck::review_day_words` is a SET to avoid.
    ///
    /// Answered from the event log rather than the folded deck because the
    /// deck keeps review days at UTC-day grain, and a local day is a calendar
    /// fact this server refuses to compute — for a UTC-3 learner a UTC day
    /// rolls over at 21:00, so an evening session would report tomorrow's
    /// count. The client sends its own midnight, matching the contract
    /// `gainsFrom` and `/v2/stats/engagement` already follow.
    ///
    /// Returns the lemmas rather than a count (SV-10) so the caller can UNION
    /// them with the words practised in a scene before counting. A day's
    /// distinct reviews is a few hundred strings at most, and a count on each
    /// side separately would double-count every word that was both drilled
    /// and used.
    async fn reviewed_lemmas_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>>;

    /// The DISTINCT surfaces this user PRODUCED in a scene at or after
    /// `since_ms` — the other half of "words reviewed today" (SV-10).
    ///
    /// Surfaces, not lemmas: `token_encounters` is Level-1 and stores what was
    /// actually said. The caller lemmatizes with the same analyzer the fold
    /// uses, which is the only way the two halves can be compared at all.
    ///
    /// Production only (`chat:spoken:` and `chat:echo:`). Reading a word an
    /// NPC said is exposure, not retrieval, and counting it would make a
    /// scene where the learner said nothing report a day's work. Echoes count
    /// because the founder's rule is that production counts whenever the word
    /// is uttered — the echo split prices it lower, it does not erase it.
    async fn scene_practice_surfaces_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>>;

    /// The persisted Level-2 projection for `(user, lang)` (SV-26), or `None`
    /// when absent or stamped with a different `projection_version` — a code
    /// change to any fold input must re-fold rather than serve stale numbers.
    async fn lemma_state_load(
        &self,
        user_id: &str,
        lang: &str,
        projection_version: i32,
    ) -> anyhow::Result<Option<PersistedProjection>>;

    /// Replace the persisted projection for `(user, lang)`.
    ///
    /// A full replace, not a merge: the rows are a snapshot of one fold, and a
    /// partial write would leave a lemma's state from one fold beside the
    /// cursor from another — which reads as complete and is not. Cheap because
    /// this runs on a fold, not per request.
    async fn lemma_state_save(
        &self,
        user_id: &str,
        lang: &str,
        projection: &PersistedProjection,
        projection_version: i32,
    ) -> anyhow::Result<SnapshotSave>;

    /// Engagement sessions for the stats read, **pre-aggregated to
    /// `(bucket, kind, source)`** — one synthetic session per group, carrying
    /// the summed `engaged_ms` / `speaking_ms` / `spoken_token_count` and
    /// `started_at_ms` pinned to the bucket start.
    ///
    /// Measured, not guessed (`crates/savi-core/tests/engagement_scale.rs`):
    /// folding 200k sessions costs 21ms, so the projection was never the
    /// bottleneck — moving ~10MB of rows out of Postgres was. Grouping in the
    /// STORE cuts the transfer while leaving every Level-2 fold untouched.
    ///
    /// Returning sessions rather than a new row type is what keeps the
    /// projection identical: `bucket_over` attributes a session wholly to its
    /// `started_at_ms` bucket (it never splits one across buckets), and all
    /// four folds are sums keyed on subsets of this grain — so they cannot
    /// tell a group from the rows it replaces.
    ///
    /// `source` stays in the grain because the stats read re-projects
    /// `ambient` sessions by app name at READ time (the `deliberateApps`
    /// setting). Dropping it would bake in a `kind` that is meant to stay
    /// re-derivable, and silently break that setting on historical data.
    async fn sessions_rolled_up(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>>;

    /// [`Self::sessions_rolled_up`] restricted to sessions whose `source`
    /// starts with `source_prefix` — the `import:netflix:` rows the stats
    /// read turns into `importedDays`.
    ///
    /// Those rows are read over a window padded a day either side of the
    /// measured one, so that a date-only import keeps its recorded calendar
    /// date when the viewer changes timezone. Reading that padded window with
    /// the plain rollup transferred the ENTIRE measured rollup a second time
    /// (a superset of it, in fact) on every stats read, to keep the handful of
    /// import groups — the same shape of waste SV-49 removed from the
    /// gap-bridging path with [`Self::deliberate_ambient_sessions`].
    ///
    /// This default impl IS the reference semantics, over
    /// [`Self::sessions_rolled_up`]. `PgStore` overrides it to filter in SQL —
    /// the entire point — and the in-memory store overrides it to keep its
    /// transfer counter honest.
    async fn sessions_rolled_up_by_source_prefix(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
        source_prefix: &str,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        let rolled = self
            .sessions_rolled_up(user_id, lang, from_ms, to_ms, bucket_ms)
            .await?;
        Ok(rolled
            .into_iter()
            .filter(|s| source_has_prefix(s, source_prefix))
            .collect())
    }

    /// Engagement sessions started in `[from_ms, to_ms)`, optionally one
    /// language, ordered by `started_at_ms`.
    ///
    /// The window is a half-open range of **UTC instants** — no calendar
    /// arithmetic happens in the store or anywhere above it. The Level-2 fold
    /// into buckets is savi-core's job; cutting local days out of those is the
    /// client's.
    async fn sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>>;

    /// The `ambient:` sessions of the user's deliberate-practice apps only —
    /// the raw rows the stats read's gap-bridging needs (SV-49).
    ///
    /// The bridging path used to call [`Self::sessions`] and filter in the
    /// handler, which transferred EVERY session in the window to keep a
    /// handful: ~100 stats reads/day × ~1,050 rows was ~24 MB/day of Supabase
    /// egress for a feature that only ever looks at the named apps' rows.
    ///
    /// The filter is a superset of what bridging keeps, by design: it matches
    /// on the `ambient:` source prefix and [`is_deliberate_bundle`], but NOT
    /// on `kind` — an unknown kind degrades to `Ambient` at read time (see
    /// `row_to_session`), and re-deriving that fallback in SQL would fork the
    /// rule. `bridge_deliberate_gaps` stays the arbiter; a few extra rows cost
    /// nothing, a missing row silently loses practice time.
    ///
    /// This default impl IS the reference semantics, over [`Self::sessions`].
    /// `PgStore` overrides it to filter in SQL — the entire point — and the
    /// in-memory store overrides it to keep its transfer counter honest.
    async fn deliberate_ambient_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bundles: &[String],
    ) -> anyhow::Result<Vec<EngagementSession>> {
        let raw = self.sessions(user_id, lang, from_ms, to_ms).await?;
        Ok(raw
            .into_iter()
            .filter(|s| session_is_deliberate_ambient(s, bundles))
            .collect())
    }

    /// All settings rows for one user, keyed by setting name.
    async fn settings(
        &self,
        user_id: &str,
    ) -> anyhow::Result<BTreeMap<String, SettingRow>>;

    /// Last-write-wins upsert: applied iff `updated_at_ms >=` the stored
    /// timestamp (ties accept — two builders' devices, not a consensus
    /// problem). Returns the WINNING row either way, so the caller always
    /// converges on the stored state.
    async fn put_setting(
        &self,
        user_id: &str,
        key: &str,
        value: serde_json::Value,
        updated_at_ms: i64,
    ) -> anyhow::Result<SettingRow>;

    /// INSERT once per sample. Reads after conflicts return the same winner.
    async fn recall(
        &self,
        user: &str,
        key: &str,
        slot: i16,
        record: Option<&str>,
    ) -> anyhow::Result<Vec<String>>;

    /// The stored resume point for one episode, if any.
    async fn playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
    ) -> anyhow::Result<Option<PlaybackPositionRow>>;

    /// Last-write-wins upsert of a resume point: applied iff
    /// `row.updated_at_ms >=` the stored one. Returns the WINNING row either
    /// way, so a client that lost the race converges without a re-fetch.
    async fn put_playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
        row: PlaybackPositionRow,
    ) -> anyhow::Result<PlaybackPositionRow>;

    /// The user's sealed Drive refresh token, if connected.
    async fn drive_token_get(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>>;

    /// Upsert the sealed refresh token as UNCONFIRMED (re-connect replaces and
    /// resets confirmation; `created_at_ms` is preserved on replace).
    async fn drive_token_put(
        &self,
        user_id: &str,
        refresh_token_enc: Vec<u8>,
        google_email: Option<String>,
        scope: &str,
        now_ms: i64,
    ) -> anyhow::Result<()>;

    /// Mark the user's pending link confirmed. Returns the row, or `None`
    /// when there is nothing to confirm. Idempotent.
    async fn drive_token_confirm(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>>;

    async fn drive_token_delete(&self, user_id: &str) -> anyhow::Result<()>;

    /// Record an in-flight OAuth dance; sweeps expired rows as a side effect.
    async fn oauth_state_put(
        &self,
        state: &str,
        user_id: &str,
        pkce_verifier: &str,
        now_ms: i64,
    ) -> anyhow::Result<()>;

    /// SINGLE-USE take: removes and returns the row (None = unknown or
    /// already used). Expiry (OAUTH_STATE_TTL_MS) is the caller's check so the
    /// row is consumed either way.
    async fn oauth_state_take(
        &self,
        state: &str,
    ) -> anyhow::Result<Option<OauthStateRow>>;

    /// A cached artwork lookup. GLOBAL, not per-user — a show's poster is a
    /// fact about the show.
    async fn poster_get(
        &self,
        show_key: &str,
    ) -> anyhow::Result<Option<PosterRow>>;

    /// Upsert a lookup (a match or a recorded miss).
    async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()>;

    /// The user's stored API keys, optionally one provider, oldest first —
    /// the rotation order the subtitle fetch path uses.
    async fn api_keys(
        &self,
        user_id: &str,
        provider: Option<&str>,
    ) -> anyhow::Result<Vec<ApiKeyRow>>;

    /// Store one key unless the user already holds `caps` worth; `false`
    /// when refused.
    ///
    /// The count and the insert are ONE operation. As a count in the handler
    /// followed by an insert, sixteen simultaneous POSTs all counted zero and
    /// all inserted — and every stored key is another provider attempt.
    async fn api_key_put(
        &self,
        user_id: &str,
        row: ApiKeyRow,
        caps: KeyCaps,
    ) -> anyhow::Result<bool>;

    /// True when a row was deleted (false = unknown id, or another user's).
    async fn api_key_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool>;

    /// Quota bookkeeping: skip this key until `until_ms`. A no-op for a
    /// foreign or unknown id.
    async fn api_key_mark_exhausted(
        &self,
        user_id: &str,
        id: &str,
        until_ms: i64,
    ) -> anyhow::Result<()>;

    /// Upsert one saved scene (SV-10). A scene is saved repeatedly as it is
    /// played, so this replaces rather than inserts — unless it is a
    /// tombstone, which this never overwrites ([`ChatWrite::Deleted`]).
    async fn chat_session_put(
        &self,
        user_id: &str,
        row: ChatSessionRow,
    ) -> anyhow::Result<ChatWrite<()>>;

    /// Record one appended turn on an EXISTING, live scene.
    ///
    /// On a tombstone this only raises `part_count` to cover the turn, and
    /// answers [`ChatWrite::Deleted`]: the caller removes the object it just
    /// wrote, and if that fails, a repeated DELETE still knows the part is
    /// there to remove.
    ///
    /// An update, never an upsert. Appending used to read the row, write the
    /// object, then upsert the whole row back — so a DELETE landing between
    /// the read and the upsert was undone by it, and the deleted scene came
    /// back. A turn for a scene that is gone now finds nothing to update.
    async fn chat_session_append(
        &self,
        user_id: &str,
        id: &str,
        turn: ChatTurnUpdate,
    ) -> anyhow::Result<ChatWrite<ChatSessionRow>>;

    /// This user's LIVE scenes, newest first. `lang` filters when given.
    async fn chat_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
    ) -> anyhow::Result<Vec<ChatSessionRow>>;

    /// One scene, tombstones INCLUDED — the handlers decide what a
    /// tombstone means for their route.
    async fn chat_session(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<Option<ChatSessionRow>>;

    /// Mark a scene deleted and wipe its text, answering the row as it now
    /// stands; `None` when there is no such row. Idempotent: on a tombstone
    /// it keeps the first `deleted_at_ms`, so a retried DELETE re-reads the
    /// final `part_count` and finishes the object cleanup.
    async fn chat_session_tombstone(
        &self,
        user_id: &str,
        id: &str,
        at_ms: i64,
    ) -> anyhow::Result<Option<ChatSessionRow>>;

    /// REPLACE-upsert one uploaded subtitle file under its episode identity
    /// (user + lang + tmdb + season + episode) — the simulate flow's upload
    /// cache.
    async fn subtitle_upload_put(
        &self,
        user_id: &str,
        row: SubtitleUploadRow,
    ) -> anyhow::Result<()>;

    /// The cached upload for one episode, if any.
    async fn subtitle_upload_get(
        &self,
        user_id: &str,
        lang: &str,
        tmdb_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> anyhow::Result<Option<SubtitleUploadRow>>;

    /// REPLACE-upsert one simulation: any existing row for the same
    /// (user, lang, tmdb_id, media_type, season, watch_glossed) is deleted
    /// first — children cascade — then the new row + genres + gains land in
    /// one transaction. A film's season is `None`; two films collapse onto
    /// the same identity via `COALESCE(season_number, -1)` (SV-48), so a
    /// film and a series sharing a `tmdb_id` never collide.
    async fn simulation_put(
        &self,
        user_id: &str,
        row: ShowSimulationRow,
        genres: &[String],
        gains: &[SimGainRow],
    ) -> anyhow::Result<()>;

    /// One user + language's simulations, newest first, each with its genres
    /// (the watchlist filters on them client-side).
    async fn simulations(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>>;

    /// Full detail: row + genres + gains (lemma-sorted). None = absent or
    /// another user's.
    async fn simulation_get(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<SavedSimulation>;

    /// True when a row was deleted (children cascade with it).
    async fn simulation_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool>;
}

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
        saved_only: bool,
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
        rows.retain(|item| {
            !retired.contains(
                &crate::review_pipeline::content::item_source_key(item),
            )
        });
        if saved_only {
            rows.retain(crate::watch_review::is_saved);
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

#[async_trait]
impl Store for InMemoryStore {
    async fn watch_context_compare_and_set(
        &self,
        user: &str,
        key: &str,
        previous: Option<&str>,
        payload: &str,
    ) -> anyhow::Result<bool> {
        let mut inner = self.inner.lock().unwrap();
        let id = (user.to_owned(), key.to_owned());
        if inner.watch_context.get(&id).map(|v| v.0.as_str()) != previous {
            return Ok(false);
        }
        inner
            .watch_context
            .insert(id, (payload.to_owned(), savi_core::event::now_ms()));
        Ok(true)
    }

    async fn reading_list(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::reading::Summary>> {
        let inner = self.inner.lock().unwrap();
        let mut rows: Vec<_> = inner
            .reading
            .iter()
            .filter(|((u, _), _)| u == user)
            .map(|(_, r)| r.summary())
            .collect();
        rows.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(rows)
    }
    async fn reading_get(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<Option<crate::reading::Record>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .reading
            .get(&(user.into(), id.into()))
            .cloned())
    }
    async fn reading_create(
        &self,
        user: &str,
        record: crate::reading::Record,
    ) -> anyhow::Result<(crate::reading::Record, bool)> {
        let mut inner = self.inner.lock().unwrap();
        let key = (user.into(), record.document.id.clone());
        if let Some(old) = inner.reading.get(&key) {
            return Ok((old.clone(), false));
        }
        inner.reading.insert(key, record.clone());
        Ok((record, true))
    }
    async fn reading_update(
        &self,
        user: &str,
        id: &str,
        version: i64,
        progress: crate::reading::Progress,
    ) -> anyhow::Result<Option<crate::reading::Record>> {
        let mut inner = self.inner.lock().unwrap();
        let Some(row) = inner.reading.get_mut(&(user.into(), id.into())) else {
            return Ok(None);
        };
        if row.version != version {
            return Ok(None);
        }
        row.progress = progress;
        row.version += 1;
        row.updated_at_ms = savi_core::event::now_ms();
        Ok(Some(row.clone()))
    }

    async fn review_content(
        &self,
        user: &str,
        source: &str,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .review_content
            .get(&(user.into(), source.into()))
            .cloned())
    }
    async fn review_commit_content(
        &self,
        user: &str,
        commit: &crate::review_pipeline::content::ContentCommit,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>> {
        let mut i = self.inner.lock().unwrap();
        let key = (user.into(), commit.source_id.clone());
        let old = i.review_content.get(&key).cloned();
        let next = commit.manifest(old.as_ref().map_or(1, |m| m.revision + 1));
        if old
            .as_ref()
            .is_some_and(|m| m.fingerprint == next.fingerprint)
        {
            return Ok(old);
        }
        if old.as_ref().map_or(0, |m| m.revision) != commit.expected_revision {
            return Ok(None);
        }
        for id in &next.analysis_ids {
            anyhow::ensure!(
                i.review_jobs
                    .get(&(user.into(), id.clone()))
                    .is_some_and(|j| j.line.episode_id.replace(':', "_")
                        == next.episode_id),
                "Snapshot contains an unavailable or different episode cue"
            );
        }
        i.review_content.insert(key, next.clone());
        let interested: HashSet<_> = i
            .review_jobs
            .values()
            .filter(|j| j.user == user && j.interested)
            .map(crate::review_pipeline::content::cue_key)
            .collect();
        let referenced: HashSet<_> = i
            .review_content
            .iter()
            .filter(|((u, _), m)| u == user && !m.deleted)
            .flat_map(|(_, m)| m.analysis_ids.iter().cloned())
            .collect();
        let committed_cues: HashSet<_> = next
            .analysis_ids
            .iter()
            .filter_map(|id| i.review_jobs.get(&(user.into(), id.clone())))
            .map(crate::review_pipeline::content::cue_key)
            .collect();
        for j in i.review_jobs.values_mut().filter(|j| j.user == user) {
            let episode = j.line.episode_id.replace(':', "_");
            if (episode == next.episode_id
                || old.as_ref().is_some_and(|m| m.episode_id == episode))
                && !referenced.contains(&j.id)
                && (next.deleted
                    || !j.interested
                    || committed_cues
                        .contains(&crate::review_pipeline::content::cue_key(j))
                    || old
                        .as_ref()
                        .is_some_and(|m| m.analysis_ids.contains(&j.id)))
            {
                j.status = "superseded".into();
                j.lease.clear();
                j.analysis = None;
                j.error = Some("source_changed".into());
            }
        }
        for id in &next.analysis_ids {
            if let Some(j) = i.review_jobs.get_mut(&(user.into(), id.clone())) {
                j.interested |= interested
                    .contains(&crate::review_pipeline::content::cue_key(j));
                if matches!(j.status.as_str(), "staged" | "superseded") {
                    j.status = "queued".into();
                    j.lease.clear();
                    j.attempts = 0;
                    j.available_at = 0;
                    j.error = None;
                }
            }
        }
        Ok(Some(next))
    }
    async fn review_worker_heartbeat(&self, now: i64) -> anyhow::Result<()> {
        let mut i = self.inner.lock().unwrap();
        i.review_worker_seen = Some(i.review_worker_seen.unwrap_or(0).max(now));
        Ok(())
    }
    async fn review_worker_seen(&self) -> anyhow::Result<Option<i64>> {
        Ok(self.inner.lock().unwrap().review_worker_seen)
    }
    async fn review_imported(&self, user: &str) -> anyhow::Result<bool> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .review_bootstrapped
            .contains(user))
    }
    async fn review_reconcile(
        &self,
        job: &crate::review_pipeline::Job,
    ) -> anyhow::Result<()> {
        let mut i = self.inner.lock().unwrap();
        let Some(current) =
            i.review_jobs.get(&(job.user.clone(), job.id.clone()))
        else {
            return Ok(());
        };
        if current.lease != job.lease || current.status != "ready" {
            return Ok(());
        }
        let Some(a) = current.analysis.clone() else {
            return Ok(());
        };

        for t in &a.targets {
            if let Some(k) = t.covered_by.as_ref().and_then(|id| {
                i.review_knowledge.get_mut(&(job.user.clone(), id.clone()))
            }) {
                if matches!(
                    k.source.as_str(),
                    "confirmed" | "established_prior_study"
                ) && !k.points.contains(&t.point.id)
                {
                    k.points.push(t.point.id.clone());
                }
            }
        }
        for ((u, _), item) in i
            .watch_review
            .iter_mut()
            .filter(|((u, _), _)| u == &job.user)
        {
            let _ = u;
            if let Some(point) =
                crate::review_pipeline::legacy_point(item, job, &a)
            {
                item.learning_point = Some(point);
            }
        }
        Ok(())
    }
    async fn review_provider_run(
        &self,
        job: &crate::review_pipeline::Job,
        run: crate::review_pipeline::brainbase::Run,
    ) -> anyhow::Result<bool> {
        let mut i = self.inner.lock().unwrap();
        let spent = i
            .review_jobs
            .values()
            .filter(|j| {
                j.user == job.user
                    && j.provider_run.as_ref().is_some_and(|r| {
                        r.started_at_ms >= run.started_at_ms - 3600000
                    })
            })
            .count();
        let Some(j) =
            i.review_jobs.get_mut(&(job.user.clone(), job.id.clone()))
        else {
            return Ok(false);
        };
        if j.lease != job.lease
            || j.status != "running"
            || (run.thread_id.is_none() && j.provider_run.is_some())
            || (j.provider_run.is_none() && spent >= 10)
        {
            return Ok(false);
        }
        j.provider_run = Some(run);
        Ok(true)
    }
    async fn review_retry_failed(&self, user: &str) -> anyhow::Result<u64> {
        let mut i = self.inner.lock().unwrap();
        let mut count = 0;
        for j in i.review_jobs.values_mut().filter(|j| {
            j.user == user && matches!(j.status.as_str(), "failed" | "deferred")
        }) {
            j.status = "queued".into();
            j.error = None;
            j.attempts = 0;
            j.available_at = 0;
            j.lease.clear();
            count += 1;
        }
        for ((u, _), (_, available, blocked)) in i
            .reading_prepared
            .iter_mut()
            .filter(|((u, _), _)| u == user)
        {
            let _ = u;
            if *blocked {
                *blocked = false;
                *available = 0;
                count += 1;
            }
        }
        Ok(count)
    }
    async fn review_retry(&self, user: &str, id: &str) -> anyhow::Result<bool> {
        let mut inner = self.inner.lock().unwrap();
        let Some(j) = inner.review_jobs.get_mut(&(user.into(), id.into()))
        else {
            return Ok(false);
        };
        if !matches!(j.status.as_str(), "failed" | "retry") {
            return Ok(false);
        };
        j.status = "queued".into();
        j.attempts = 0;
        j.available_at = 0;
        j.lease.clear();
        j.error = None;
        Ok(true)
    }
    async fn review_ingest_reading(&self, now: i64) -> anyhow::Result<bool> {
        use crate::review_pipeline::ingestion;
        let mut i = self.inner.lock().unwrap();
        let Some(((user, id), record)) = i
            .reading
            .iter()
            .find(|((u, id), r)| {
                let (offset, available, _) = i
                    .reading_prepared
                    .get(&(u.clone(), id.clone()))
                    .copied()
                    .unwrap_or_default();
                r.document.lang == "ja"
                    && offset < r.document.sentences.len()
                    && available <= now
                    && i.settings
                        .get(&(u.clone(), "saviBackgroundReview".into()))
                        .is_some_and(|v| v.value == "true")
            })
            .map(|(k, r)| (k.clone(), r.clone()))
        else {
            return Ok(false);
        };
        let offset = i
            .reading_prepared
            .get(&(user.clone(), id.clone()))
            .map_or(0, |v| v.0);
        let end =
            (offset + ingestion::BATCH).min(record.document.sentences.len());
        let jobs = ingestion::jobs(
            &user,
            &id,
            &record.document.title,
            &record.document.author,
            offset,
            &record.document.sentences[offset.saturating_sub(3)..end],
        );
        let additional = jobs
            .iter()
            .filter(|j| {
                !i.review_jobs.contains_key(&(user.clone(), j.id.clone()))
            })
            .count();
        if i.review_jobs
            .iter()
            .filter(|((u, _), j)| {
                u == &user
                    && matches!(
                        j.status.as_str(),
                        "queued" | "retry" | "running" | "staged"
                    )
            })
            .count()
            + additional
            > 10000
        {
            i.reading_prepared
                .insert((user, id), (offset, now + 3600000, true));
            return Ok(false);
        }
        for j in jobs {
            i.review_jobs
                .entry((user.clone(), j.id.clone()))
                .or_insert(j);
        }
        i.reading_prepared.insert((user, id), (end, 0, false));
        Ok(true)
    }
    async fn review_profile(
        &self,
        user: &str,
    ) -> anyhow::Result<serde_json::Value> {
        let i = self.inner.lock().unwrap();
        let mut records: Vec<_> = i
            .review_knowledge
            .iter()
            .filter(|((u, _), _)| u == user)
            .map(|(_, k)| k)
            .collect();
        records.sort_by_key(|k| (k.source != "confirmed", &k.id));
        Ok(serde_json::json!({"recordCount":records.len(),
            "sample":records.iter().take(64)
            .map(|k|serde_json::json!({"id":k.id,"forms":k.forms.iter().take(3)
            .collect::<Vec<_>>(),"source":k.source,"meaning":k.meaning.chars()
            .take(128).collect::<String>()})).collect::<Vec<_>>() }))
    }
    async fn review_view_revision(&self, user: &str) -> anyhow::Result<String> {
        let i = self.inner.lock().unwrap();
        let mut rows: Vec<_> = i
            .watch_review
            .iter()
            .filter(|((u, _), _)| u == user)
            .collect();
        rows.sort_by_key(|(key, _)| *key);
        let mut manifests: Vec<_> = i
            .review_content
            .iter()
            .filter(|((u, _), _)| u == user)
            .collect();
        manifests.sort_by_key(|(key, _)| *key);
        let mut context: Vec<_> = i
            .watch_context
            .iter()
            .filter(|((u, k), _)| u == user && k.starts_with("decision:"))
            .collect();
        context.sort_by_key(|(key, _)| *key);
        let mut knowledge: Vec<_> = i
            .review_knowledge
            .iter()
            .filter(|((u, _), _)| u == user)
            .collect();
        knowledge.sort_by_key(|(key, _)| *key);
        Ok(crate::review_pipeline::hash(&serde_json::to_string(&(
            rows,
            i.watch_actions.get(user),
            manifests,
            context,
            knowledge,
        ))?))
    }
    async fn review_revision(&self, user: &str) -> anyhow::Result<i64> {
        self.revision_reads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(*self
            .inner
            .lock()
            .unwrap()
            .review_revisions
            .get(user)
            .unwrap_or(&0))
    }
    async fn review_progress(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<serde_json::Value>> {
        let i = self.inner.lock().unwrap();
        let mut counts =
            std::collections::BTreeMap::<(String, String), (i64, i64)>::new();
        for j in i.review_jobs.values().filter(|j| j.user == user) {
            let entry = counts
                .entry((
                    crate::review_pipeline::ingestion::episode_group(
                        &j.line.episode_id,
                    ),
                    if j.status == "retry"
                        && j.error.as_deref() == Some("analysis_daily_budget")
                    {
                        "budget_wait".into()
                    } else {
                        j.status.clone()
                    },
                ))
                .or_default();
            entry.0 += 1;
            if entry.1 == 0 || j.available_at < entry.1 {
                entry.1 = j.available_at;
            }
        }
        Ok(counts
            .into_iter()
            .map(|((episode, status), (count, next))| {
                serde_json::json!({"episodeId":episode,
            "status":status,
            "count":count,
        "nextAttemptAtMs":next})
            })
            .collect())
    }
    async fn review_recent(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<serde_json::Value>> {
        let i = self.inner.lock().unwrap();
        let mut rows = i
            .review_jobs
            .values()
            .filter(|j| j.user == user)
            .cloned()
            .collect::<Vec<_>>();
        rows.sort_by_key(|j| (!j.interested, j.available_at));
        rows.truncate(100);
        Ok(rows
            .iter()
            .map(crate::review_pipeline::job_status)
            .collect())
    }
    async fn review_cue_job(
        &self,
        user: &str,
        cue: &crate::review_pipeline::Job,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
        let i = self.inner.lock().unwrap();
        let key = crate::review_pipeline::content::cue_key(cue);
        Ok(i.review_jobs
            .values()
            .filter(|j| {
                j.user == user
                    && j.status != "staged"
                    && crate::review_pipeline::content::cue_key(j) == key
            })
            .min_by_key(|j| {
                (
                    j.status == "superseded",
                    !i.review_content.iter().any(|((u, _), m)| {
                        u == user
                            && !m.deleted
                            && m.analysis_ids.contains(&j.id)
                    }),
                    j.id != cue.id,
                    j.id.clone(),
                )
            })
            .cloned())
    }
    async fn review_reserve_analysis(
        &self,
        job: &crate::review_pipeline::Job,
        now: i64,
        account_limit: i64,
        global_limit: i64,
    ) -> anyhow::Result<bool> {
        let cap = |n: i64| {
            if job.interested {
                n
            } else {
                (n * 3 / 4).max(1).min(n)
            }
        };
        let (account_limit, global_limit) =
            (cap(account_limit), cap(global_limit));
        let mut i = self.inner.lock().unwrap();
        if !i
            .review_jobs
            .get(&(job.user.clone(), job.id.clone()))
            .is_some_and(|j| {
                j.status == "running"
                    && j.lease == job.lease
                    && j.available_at > now
            })
        {
            return Ok(false);
        }
        if i.review_analysis_starts
            .iter()
            .any(|(u, l, _)| u == &job.user && l == &job.lease)
        {
            return Ok(true);
        }
        let day = now.div_euclid(86400000);
        i.review_analysis_starts.retain(|(_, _, d)| *d >= day - 30);
        let global = i
            .review_analysis_starts
            .iter()
            .filter(|(_, _, d)| *d == day)
            .count() as i64;
        let account = i
            .review_analysis_starts
            .iter()
            .filter(|(u, _, d)| u == &job.user && *d == day)
            .count() as i64;
        if account >= account_limit || global >= global_limit {
            return Ok(false);
        }
        i.review_analysis_starts.push((
            job.user.clone(),
            job.lease.clone(),
            day,
        ));
        Ok(true)
    }
    async fn review_enqueue(
        &self,
        mut job: crate::review_pipeline::Job,
    ) -> anyhow::Result<String> {
        let mut i = self.inner.lock().unwrap();
        if job.interested && job.status != "staged" {
            let cue = crate::review_pipeline::content::cue_key(&job);
            let existing = i
                .review_jobs
                .values()
                .filter(|j| {
                    j.user == job.user
                        && j.status != "staged"
                        && crate::review_pipeline::content::cue_key(j) == cue
                })
                .min_by_key(|j| {
                    (
                        j.status == "superseded",
                        !i.review_content.iter().any(|((u, _), m)| {
                            u == &job.user
                                && !m.deleted
                                && m.analysis_ids.contains(&j.id)
                        }),
                        j.id != job.id,
                        j.id.clone(),
                    )
                })
                .cloned();
            if let Some(current) = existing {
                job = current;
                job.interested = true;
            } else if i.review_content.iter().any(|((u, _), m)| {
                u == &job.user
                    && m.episode_id == job.line.episode_id.replace(':', "_")
                    && m.deleted
            }) {
                job.status = "superseded".into();
                job.error = Some("source_changed".into());
            }
        }
        let accepted_id = job.id.clone();
        let key = (job.user.clone(), job.id.clone());
        if let Some(old) = i.review_jobs.get_mut(&key) {
            old.interested |= job.interested;
            if old.status == "paused"
                || (job.interested
                    && (old.status == "staged"
                        || (old.status == "retry"
                            && old.error.as_deref()
                                == Some("analysis_daily_budget"))))
            {
                old.status = "queued".into();
                old.available_at = 0;
                old.attempts = 0;
            }
            return Ok(accepted_id);
        }
        let active = i
            .review_jobs
            .values()
            .filter(|j| {
                j.user == job.user
                    && matches!(
                        j.status.as_str(),
                        "queued" | "retry" | "running" | "staged"
                    )
            })
            .count();
        anyhow::ensure!(
            active < if job.interested { 10500 } else { 10000 },
            "Analysis queue limit reached"
        );
        if i.review_jobs.keys().filter(|(u, _)| u == &job.user).count() >= 10000
        {
            let evict = i
                .review_jobs
                .iter()
                .filter(|((u, _), j)| {
                    u == &job.user
                        && matches!(j.status.as_str(), "ready" | "complete")
                        && j.provider_run.is_none()
                        && !i.review_content.iter().any(|((u, _), m)| {
                            u == &job.user && m.analysis_ids.contains(&j.id)
                        })
                })
                .min_by_key(|(_, j)| j.available_at)
                .map(|(key, _)| key.clone());
            if let Some(key) = evict {
                i.review_jobs.remove(&key);
            }
        }
        i.review_jobs.insert(key, job);
        Ok(accepted_id)
    }
    async fn review_job(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .review_jobs
            .get(&(user.into(), id.into()))
            .cloned())
    }
    async fn review_claim(
        &self,
        now: i64,
        lease_ms: i64,
        interested_only: bool,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
        let mut i = self.inner.lock().unwrap();
        let running = i
            .review_jobs
            .values()
            .filter(|j| j.status == "running" && j.available_at > now)
            .count();
        if running >= if interested_only { 4 } else { 3 } {
            return Ok(None);
        }
        for j in i.review_jobs.values_mut() {
            if j.status == "running" && j.attempts >= 5 && j.available_at <= now
            {
                j.status = "failed".into();
                j.error = Some("lease_exhausted".into());
            }
        }
        let settings = &i.settings;
        let key = i
            .review_jobs
            .iter()
            .filter(|(_, j)| {
                let on = |name: &str| {
                    settings.get(&(j.user.clone(), name.into())).is_some_and(
                        |v| v.value_type == "bool" && v.value == "true",
                    )
                };
                let resume = j.status == "paused"
                    && on("saviBackgroundReview")
                    && (!j.interested || on("saviSavePausedHovers"))
                    && (!j.requires_transcript_sync
                        || on("transcriptSync.enabled"));
                j.available_at <= now
                    && (!interested_only || j.interested)
                    && j.attempts < 5
                    && (matches!(
                        j.status.as_str(),
                        "queued" | "retry" | "running"
                    ) || (j.status == "ready" && j.interested)
                        || resume)
            })
            .min_by_key(|(_, j)| (!j.interested, j.available_at))
            .map(|(key, _)| key.clone());
        let Some(j) = key.and_then(|key| i.review_jobs.get_mut(&key)) else {
            return Ok(None);
        };
        j.status = "running".into();
        j.attempts += 1;
        j.lease = uuid::Uuid::new_v4().to_string();
        j.available_at = now + lease_ms;
        Ok(Some(j.clone()))
    }
    async fn review_finish(
        &self,
        job: &crate::review_pipeline::Job,
        analysis: Option<crate::review_pipeline::Analysis>,
        error: Option<String>,
        now: i64,
    ) -> anyhow::Result<bool> {
        let mut i = self.inner.lock().unwrap();
        let Some(j) =
            i.review_jobs.get_mut(&(job.user.clone(), job.id.clone()))
        else {
            return Ok(false);
        };
        if j.lease != job.lease
            || j.status != "running"
            || j.available_at <= now
        {
            return Ok(false);
        }
        let pending = error.as_deref() == Some("provider_pending");
        let daily_wait = error.as_deref() == Some("analysis_daily_budget");
        let budget_wait = daily_wait
            || error.as_deref() == Some("provider_budget_or_stale_lease");
        let disabled = error.as_deref() == Some("disabled");
        if pending || budget_wait || disabled {
            j.attempts = 0;
        }
        j.status = if error
            .as_deref()
            .is_some_and(crate::review_pipeline::brainbase::permanent)
        {
            "failed"
        } else if error.as_deref() == Some("disabled") {
            "paused"
        } else if error.as_deref() == Some("needs_context") {
            "deferred"
        } else if analysis.is_some() {
            "ready"
        } else if j.attempts >= 5 {
            "failed"
        } else {
            "retry"
        }
        .into();
        j.analysis = analysis;
        j.error = error;
        j.available_at = if daily_wait && j.interested && !job.interested {
            now
        } else if daily_wait {
            (now.div_euclid(86400000) + 1) * 86400000
        } else if budget_wait {
            now + 60_000
        } else if pending {
            now + 10_000
        } else if j.analysis.is_some() || disabled {
            now
        } else {
            now + 30_000 * (1_i64 << j.attempts.min(5))
        };
        Ok(true)
    }
    async fn review_all_knowledge(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
        self.vocabulary_snapshot_reads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(memory_knowledge(&self.inner.lock().unwrap(), user, &[]))
    }
    async fn review_knowledge(
        &self,
        user: &str,
        forms: &[String],
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
        if forms.is_empty() {
            return Ok(vec![]);
        }
        Ok(memory_knowledge(&self.inner.lock().unwrap(), user, forms))
    }
    async fn review_import(
        &self,
        user: &str,
        records: Vec<crate::review_pipeline::Knowledge>,
    ) -> anyhow::Result<bool> {
        let mut i = self.inner.lock().unwrap();
        if !i.review_bootstrapped.insert(user.into()) {
            return Ok(false);
        }
        i.settings.insert(
            (user.into(), "saviVocabularyBootstrapped".into()),
            Leaf {
                key: "saviVocabularyBootstrapped".into(),
                value: "true".into(),
                value_type: "bool".into(),
                version: 1,
                updated_at_ms: savi_core::event::now_ms(),
            },
        );
        for k in records {
            i.review_knowledge
                .entry((user.into(), k.id.clone()))
                .or_insert(k);
        }
        *i.review_revisions.entry(user.into()).or_default() += 1;
        for j in i.review_jobs.values_mut().filter(|j| {
            j.user == user
                && !matches!(j.status.as_str(), "staged" | "superseded")
        }) {
            j.analysis = None;
            j.provider_run = None;
            j.status = "queued".into();
            j.lease.clear();
            j.attempts = 0;
            j.available_at = 0;
        }
        Ok(true)
    }
    async fn review_publish(
        &self,
        user: &str,
        id: &str,
        now: i64,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        let settings = self.settings(user).await?;
        if !settings
            .get("saviBackgroundReview")
            .is_some_and(|v| v.value == true)
            || !settings
                .get("saviSavePausedHovers")
                .is_some_and(|v| v.value == true)
        {
            return Ok(vec![]);
        }
        let mut i = self.inner.lock().unwrap();
        let key = (user.into(), id.into());
        let Some(j) = i.review_jobs.get(&key).cloned() else {
            return Ok(vec![]);
        };
        if !j.interested
            || matches!(j.status.as_str(), "staged" | "superseded" | "paused")
        {
            return Ok(vec![]);
        }
        let Some(a) = &j.analysis else {
            return Ok(vec![]);
        };
        let known = memory_knowledge(&i, user, &[]);
        let retired = memory_retired(&i, user);
        let mut out = vec![];
        for t in &a.targets {
            if crate::review_pipeline::covered_target(t, &known)
                || (t.familiarity
                    == crate::review_pipeline::Familiarity::LikelyFamiliar
                    && !crate::review_pipeline::is_learning(&t.point, &known))
            {
                continue;
            }
            let mut item = i
                .watch_review
                .iter()
                .filter(|((u, _), item)| {
                    u == user
                        && item.learning_kind == "vocabulary"
                        && item
                            .learning_point
                            .as_ref()
                            .is_some_and(|p| p.id == t.point.id)
                })
                .map(|(_, item)| item)
                .min_by_key(|item| item.created_at_ms)
                .cloned()
                .unwrap_or_else(|| {
                    crate::review_pipeline::item_for(&j, t, now)
                });
            if retired.contains(
                &crate::review_pipeline::content::item_source_key(&item),
            ) {
                crate::review_pipeline::content::refresh_source(&mut item, &j);
                i.watch_review
                    .insert((user.into(), item.id.clone()), item.clone());
            }
            let mut saved = i
                .watch_review
                .entry((user.into(), item.id.clone()))
                .or_insert(item)
                .clone();
            let actions =
                i.watch_actions.get(user).cloned().unwrap_or_default();
            crate::watch_review::fold_actions(
                std::slice::from_mut(&mut saved),
                &actions,
            );
            if t.familiarity
                == crate::review_pipeline::Familiarity::LikelyUnfamiliar
                && settings
                    .get("saviAutoAdmit")
                    .is_some_and(|v| v.value == true)
            {
                let mut rows = i
                    .watch_review
                    .iter()
                    .filter(|((u, _), _)| u == user)
                    .map(|(_, v)| v.clone())
                    .collect::<Vec<_>>();
                crate::watch_review::fold_actions(&mut rows, &actions);
                let limit = settings
                    .get("saviDailyAdmissions")
                    .and_then(|v| v.value.as_u64())
                    .unwrap_or(3)
                    .min(20) as usize;
                if let Some(action) = crate::review_pipeline::admission(
                    &saved, &rows, &actions, limit, now,
                ) {
                    crate::watch_review::apply_action(&mut saved, &action)
                        .map_err(anyhow::Error::msg)?;
                    i.watch_actions
                        .entry(user.into())
                        .or_default()
                        .push(action);
                }
            }
            out.push(saved);
        }
        let waiting = settings
            .get("saviAutoAdmit")
            .is_some_and(|v| v.value == true)
            && out.iter().any(|i| {
                i.state == "candidate"
                    && !i.dismissed
                    && i.feedback.is_none()
                    && a.targets.iter().any(|t| {
                        use crate::review_pipeline::{item_for, Familiarity};
                        t.familiarity == Familiarity::LikelyUnfamiliar
                            && item_for(&j, t, now).id == i.id
                    })
            });
        let job = i.review_jobs.get_mut(&key).unwrap();
        job.status = if waiting { "ready" } else { "complete" }.into();
        job.available_at = if waiting {
            (now.div_euclid(86400000) + 1) * 86400000
        } else {
            now
        };
        job.attempts = 0;
        job.error = waiting.then(|| "daily_limit".into());
        Ok(out)
    }
    async fn watch_context_get(
        &self,
        user: &str,
        key: &str,
    ) -> anyhow::Result<Option<String>> {
        #[cfg(test)]
        if key.starts_with("anki:")
            && self
                .fail_next_anki_read
                .swap(false, std::sync::atomic::Ordering::Relaxed)
        {
            anyhow::bail!("Anki unavailable");
        }
        Ok(self
            .inner
            .lock()
            .unwrap()
            .watch_context
            .get(&(user.into(), key.into()))
            .map(|v| v.0.clone()))
    }
    async fn watch_context_put(
        &self,
        user: &str,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()> {
        self.inner.lock().unwrap().watch_context.insert(
            (user.into(), key.into()),
            (payload.into(), savi_core::event::now_ms()),
        );
        Ok(())
    }
    async fn watch_context_existing_keys(
        &self,
        user: &str,
        keys: &[String],
    ) -> anyhow::Result<HashSet<String>> {
        let inner = self.inner.lock().unwrap();
        let owner = user.to_owned();
        Ok(keys
            .iter()
            .filter(|key| {
                inner
                    .watch_context
                    .contains_key(&(owner.clone(), (*key).clone()))
            })
            .cloned()
            .collect())
    }
    async fn watch_context_recent(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<String>> {
        let inner = self.inner.lock().unwrap();
        let mut rows: Vec<_> = inner
            .watch_context
            .iter()
            .filter(|((u, k), _)| u == user && k.starts_with("decision:"))
            .map(|(_, v)| v.clone())
            .collect();
        rows.sort_by_key(|v| std::cmp::Reverse(v.1));
        Ok(rows.into_iter().take(100).map(|v| v.0).collect())
    }
    async fn watch_review_list(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        self.review_snapshot_reads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.watch_review_snapshot(false, user, None)
    }
    async fn saved_review_items(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        self.watch_review_snapshot(true, user, None)
    }
    async fn watch_review_scoped(
        &self,
        user: &str,
        scope: crate::watch_review::ReviewScope<'_>,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        self.watch_review_snapshot(false, user, Some(scope))
    }
    async fn watch_review_is_bookmark(
        &self,
        user: &str,
        id: &str,
    ) -> anyhow::Result<bool> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .watch_review
            .get(&(user.into(), id.into()))
            .is_some_and(|item| item.kind == "bookmark"))
    }
    async fn watch_review_untimed_candidates(
        &self,
        user: &str,
        lang: &str,
        episode: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .watch_review
            .iter()
            .filter(|((owner, _), item)| {
                owner == user
                    && item.text_timing == "untimed"
                    && item.lang == lang
                    && item.episode_id == episode
            })
            .map(|(_, item)| item.clone())
            .collect())
    }
    async fn watch_review_save(
        &self,
        user: &str,
        item: crate::watch_review::WatchItem,
    ) -> anyhow::Result<crate::watch_review::WatchItem> {
        let mut inner = self.inner.lock().unwrap();
        let mut saved = inner
            .watch_review
            .entry((user.into(), item.id.clone()))
            .or_insert(item)
            .clone();
        crate::watch_review::fold_actions(
            std::slice::from_mut(&mut saved),
            inner
                .watch_actions
                .get(user)
                .map(Vec::as_slice)
                .unwrap_or(&[]),
        );
        Ok(saved)
    }
    async fn watch_review_action(
        &self,
        user: &str,
        action: crate::watch_review::WatchAction,
        daily_limit: usize,
    ) -> anyhow::Result<Option<crate::watch_review::WatchItem>> {
        let mut inner = self.inner.lock().unwrap();
        let retired = memory_retired(&inner, user);
        let mut rows: Vec<_> = inner
            .watch_review
            .iter()
            .filter(|((u, _), _)| u == user)
            .map(|(_, v)| v.clone())
            .collect();
        let actions = inner.watch_actions.entry(user.into()).or_default();
        crate::watch_review::fold_actions(&mut rows, actions);
        let Some(index) = rows.iter().position(|i| i.id == action.item_id)
        else {
            return Ok(None);
        };
        if let Some(old) = actions.iter().find(|a| a.id == action.id) {
            anyhow::ensure!(
                old.item_id == action.item_id && old.action == action.action,
                "Action ID already used for a different action"
            );
            return Ok(Some(rows[index].clone()));
        }
        if action.action == "admit"
            && rows[index].state == "scheduled"
            && !rows[index].dismissed
        {
            return Ok(Some(rows[index].clone()));
        }
        anyhow::ensure!(
            !retired.contains(
                &crate::review_pipeline::content::item_source_key(&rows[index])
            ) || matches!(
                action.action.as_str(),
                "dismiss" | "already_known" | "undo_known" | "remove_bookmark"
            ),
            "The source transcript changed; sync reviews before continuing"
        );
        crate::watch_review::check_admission(
            &rows,
            actions,
            &action,
            daily_limit,
        )
        .map_err(anyhow::Error::msg)?;
        crate::watch_review::apply_action(&mut rows[index], &action)
            .map_err(anyhow::Error::msg)?;
        let record =
            crate::watch_review::records_knowledge(&rows[index], &action);
        let learning = action.action == "learn";
        let undo = action.action == "undo_known";
        let word_action =
            crate::watch_review::word_action(&rows[index], &action);
        actions.push(action);
        if let Some(event) = word_action {
            if inner.seen.insert(event.id.clone()) {
                inner.seq += 1;
                let seq = inner.seq;
                inner.actions.push((user.into(), seq, event));
            }
        }
        if record {
            let mut k = crate::review_pipeline::confirmed_item(&rows[index]);
            if learning {
                k.source = "learning".into();
            }
            if undo {
                k.source = "undone".into();
            }
            *inner.review_revisions.entry(user.into()).or_default() += 1;
            inner
                .review_knowledge
                .insert((user.into(), k.id.clone()), k);
        }
        Ok(Some(rows[index].clone()))
    }

    async fn target_profile_get(
        &self,
        key: &str,
    ) -> anyhow::Result<Option<String>> {
        Ok(self.inner.lock().unwrap().target_profiles.get(key).cloned())
    }
    async fn target_profile_put(
        &self,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()> {
        self.inner
            .lock()
            .unwrap()
            .target_profiles
            .insert(key.into(), payload.into());
        Ok(())
    }
    async fn target_season_profiles(
        &self,
        prefix: &str,
    ) -> anyhow::Result<Vec<(String, String)>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .target_profiles
            .iter()
            .filter(|(key, _)| key.starts_with(prefix))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect())
    }
    async fn target_feedback(
        &self,
        user: &str,
        lang: &str,
        tmdb: i64,
    ) -> anyhow::Result<Vec<LearningAction>> {
        let prefix = format!("episode:{tmdb}:S");
        let base = crate::routes::base_lang(lang);
        let mut actions: Vec<_> = self
            .inner
            .lock()
            .unwrap()
            .actions
            .iter()
            .filter(|(u, _, a)| {
                u == user
                    && crate::routes::base_lang(&a.lang) == base
                    && a.source
                        .as_deref()
                        .is_some_and(|s| s.starts_with(&prefix))
                    && a.kind == ActionKind::TargetDismissedNotThis
            })
            .map(|(_, _, a)| a.clone())
            .collect();
        actions.sort_by(|a, b| {
            (a.occurred_at_ms, &a.id).cmp(&(b.occurred_at_ms, &b.id))
        });
        Ok(actions)
    }
    async fn target_pick_get(
        &self,
        user: &str,
        key: &str,
    ) -> anyhow::Result<Option<String>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .target_picks
            .get(&(user.into(), key.into()))
            .cloned())
    }
    async fn target_pick_put(
        &self,
        user: &str,
        key: &str,
        payload: &str,
    ) -> anyhow::Result<()> {
        self.inner
            .lock()
            .unwrap()
            .target_picks
            .insert((user.into(), key.into()), payload.into());
        Ok(())
    }

    async fn ingest(
        &self,
        user_id: &str,
        batch: EventBatch,
    ) -> anyhow::Result<PushResponse> {
        let mut inner = self.inner.lock().unwrap();
        let mut stored = 0;
        let mut changed_knowledge = false;
        for e in batch.encounters {
            if inner.seen.insert(e.id.clone()) {
                inner.seq += 1;
                let seq = inner.seq;
                inner.encounters.push((user_id.to_string(), seq, e));
                stored += 1;
            }
        }
        for a in batch.actions {
            if inner.seen.insert(a.id.clone()) {
                changed_knowledge |= is_word_correction(&a);
                inner.seq += 1;
                let seq = inner.seq;
                inner.actions.push((user_id.to_string(), seq, a));
                stored += 1;
            }
        }
        for mut s in batch.sessions {
            // Same clamp-don't-reject contract as PgStore: a row with no
            // usable credit is counted as stored so the client acks it,
            // but nothing is kept.
            let usable = s.sanitize(now_ms());
            if inner.seen.insert(s.id.clone()) {
                stored += 1;
                if usable {
                    inner.seq += 1;
                    let seq = inner.seq;
                    inner.sessions.push((user_id.to_string(), seq, s));
                }
            }
        }
        for r in batch.reviews {
            if inner.seen.insert(r.id.clone()) {
                inner.seq += 1;
                let seq = inner.seq;
                inner.reviews.push((user_id.to_string(), seq, r));
                stored += 1;
            }
        }
        if changed_knowledge {
            *inner.review_revisions.entry(user_id.into()).or_default() += 1;
        }
        Ok(PushResponse {
            stored,
            max_seq: inner.seq,
        })
    }

    async fn sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        let out = self.sessions_scan(user_id, lang, from_ms, to_ms);
        self.count_served(out.len());
        Ok(out)
    }

    async fn sessions_rolled_up(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        // No transfer to save in memory — grouping here anyway so both
        // backends return the same shape and the tests exercise the real path.
        // Served-rows are charged for the GROUPS, matching what Postgres
        // returns over the wire.
        let raw = self.sessions_scan(user_id, lang, from_ms, to_ms);
        let rolled = roll_up_sessions(&raw, bucket_ms);
        self.count_served(rolled.len());
        Ok(rolled)
    }

    async fn sessions_rolled_up_by_source_prefix(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
        source_prefix: &str,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        // Same rule as the trait default; overridden only so the counter
        // charges the FILTERED groups — the number Postgres would transfer.
        let raw: Vec<EngagementSession> = self
            .sessions_scan(user_id, lang, from_ms, to_ms)
            .into_iter()
            .filter(|s| source_has_prefix(s, source_prefix))
            .collect();
        let rolled = roll_up_sessions(&raw, bucket_ms);
        self.count_served(rolled.len());
        Ok(rolled)
    }

    async fn deliberate_ambient_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bundles: &[String],
    ) -> anyhow::Result<Vec<EngagementSession>> {
        // Same rule as the trait default; overridden only so the counter
        // charges the FILTERED rows — the number Postgres would transfer.
        let out: Vec<EngagementSession> = self
            .sessions_scan(user_id, lang, from_ms, to_ms)
            .into_iter()
            .filter(|s| session_is_deliberate_ambient(s, bundles))
            .collect();
        self.count_served(out.len());
        Ok(out)
    }

    async fn lemma_state_load(
        &self,
        user_id: &str,
        lang: &str,
        projection_version: i32,
    ) -> anyhow::Result<Option<PersistedProjection>> {
        let inner = self.inner.lock().unwrap();
        let Some(saved) = inner
            .lemma_state
            .get(&(user_id.to_string(), lang.to_string()))
        else {
            return Ok(None);
        };
        if saved.version != projection_version {
            return Ok(None); // a fold input changed meaning — re-fold
        }
        Ok(Some(PersistedProjection {
            rows: saved.rows.clone(),
            folded_through_seq: saved.folded_through_seq,
            folded_rows: saved.folded_rows,
            max_occurred_at_ms: saved.max_occurred_at_ms,
        }))
    }

    async fn lemma_state_save(
        &self,
        user_id: &str,
        lang: &str,
        projection: &PersistedProjection,
        projection_version: i32,
    ) -> anyhow::Result<SnapshotSave> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(old) = inner
            .lemma_state
            .get(&(user_id.to_string(), lang.to_string()))
        {
            if !snapshot_can_replace(
                projection,
                projection_version,
                old.version,
                old.folded_rows,
                old.folded_through_seq,
                old.max_occurred_at_ms,
            ) {
                return Ok(SnapshotSave::Superseded);
            }
        }
        inner.lemma_state.insert(
            (user_id.to_string(), lang.to_string()),
            SavedProjection {
                rows: projection.rows.clone(),
                folded_through_seq: projection.folded_through_seq,
                folded_rows: projection.folded_rows,
                max_occurred_at_ms: projection.max_occurred_at_ms,
                version: projection_version,
            },
        );
        Ok(SnapshotSave::Saved)
    }

    async fn word_history(
        &self,
        user: &str,
        lang: &str,
        term: &str,
    ) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
        let inner = self.inner.lock().unwrap();
        let mut encounters = inner
            .encounters
            .iter()
            .filter(|(u, _, e)| u == user && e.lang == lang)
            .map(|(_, _, e)| e)
            .collect::<Vec<_>>();
        let mut ratings = inner
            .reviews
            .iter()
            .filter(|(u, _, r)| u == user && r.lang == lang && r.lemma == term)
            .map(|(_, _, r)| r)
            .collect::<Vec<_>>();
        encounters.sort_by(|a, b| {
            (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
        });
        ratings.sort_by(|a, b| {
            (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
        });
        Ok((
            {
                let (mut exact, mut related) = (0, 0);
                encounters
                    .into_iter()
                    .filter(|e| {
                        if e.surface == term {
                            exact += 1;
                            exact <= 100
                        } else {
                            related += 1;
                            related <= 500
                        }
                    })
                    .cloned()
                    .collect()
            },
            ratings.into_iter().take(100).cloned().collect(),
        ))
    }

    async fn streams(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Streams> {
        let inner = self.inner.lock().unwrap();
        let encs = inner
            .encounters
            .iter()
            .filter(|(u, _, e)| u == user_id && e.lang == lang)
            .map(|(_, _, e)| e.clone())
            .collect();
        let acts = inner
            .actions
            .iter()
            .filter(|(u, _, a)| u == user_id && a.lang == lang)
            .map(|(_, _, a)| a.clone())
            .collect();
        let revs = inner
            .reviews
            .iter()
            .filter(|(u, _, r)| u == user_id && r.lang == lang)
            .map(|(_, _, r)| r.clone())
            .collect();
        Ok((encs, acts, revs))
    }

    async fn streams_since(
        &self,
        user_id: &str,
        lang: &str,
        after_seq: i64,
    ) -> anyhow::Result<StreamDelta> {
        if self
            .panic_on_streams
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            panic!("streams_since: test-induced panic");
        }
        let delay = self
            .stream_delay_ms
            .load(std::sync::atomic::Ordering::Relaxed);
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
        self.streams_since_calls
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let inner = self.inner.lock().unwrap();
        let mut max_seq = after_seq;
        let mut total_rows = 0i64;
        let mut encs = Vec::new();
        for (u, seq, e) in inner.encounters.iter() {
            if u != user_id || e.lang != lang {
                continue;
            }
            total_rows += 1;
            if *seq > after_seq {
                max_seq = max_seq.max(*seq);
                encs.push(e.clone());
            }
        }
        let mut acts = Vec::new();
        for (u, seq, a) in inner.actions.iter() {
            if u != user_id || a.lang != lang {
                continue;
            }
            total_rows += 1;
            if *seq > after_seq {
                max_seq = max_seq.max(*seq);
                acts.push(a.clone());
            }
        }
        let mut revs = Vec::new();
        for (u, seq, r) in inner.reviews.iter() {
            if u != user_id || r.lang != lang {
                continue;
            }
            total_rows += 1;
            if *seq > after_seq {
                max_seq = max_seq.max(*seq);
                revs.push(r.clone());
            }
        }
        Ok(StreamDelta {
            streams: (encs, acts, revs),
            max_seq,
            total_rows,
        })
    }

    async fn event_watermark(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<(Option<i64>, i64)> {
        let inner = self.inner.lock().unwrap();
        let mut max_seq: Option<i64> = None;
        let mut total_rows = 0i64;
        let mut note = |seq: i64| {
            total_rows += 1;
            max_seq = Some(max_seq.map_or(seq, |m: i64| m.max(seq)));
        };
        for (u, seq, e) in inner.encounters.iter() {
            if u == user_id && e.lang == lang {
                note(*seq);
            }
        }
        for (u, seq, a) in inner.actions.iter() {
            if u == user_id && a.lang == lang {
                note(*seq);
            }
        }
        for (u, seq, r) in inner.reviews.iter() {
            if u == user_id && r.lang == lang {
                note(*seq);
            }
        }
        Ok((max_seq, total_rows))
    }

    async fn reviewed_lemmas_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>> {
        let inner = self.inner.lock().unwrap();
        let distinct: std::collections::BTreeSet<String> = inner
            .reviews
            .iter()
            .filter(|(u, _, r)| {
                u == user_id && r.lang == lang && r.occurred_at_ms >= since_ms
            })
            .map(|(_, _, r)| r.lemma.clone())
            .collect();
        Ok(distinct.into_iter().collect())
    }

    async fn scene_practice_surfaces_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>> {
        let inner = self.inner.lock().unwrap();
        let distinct: std::collections::BTreeSet<String> = inner
            .encounters
            .iter()
            .filter(|(u, _, e)| {
                u == user_id
                    && e.lang == lang
                    && e.occurred_at_ms >= since_ms
                    && e.source.as_deref().is_some_and(is_scene_production)
            })
            .map(|(_, _, e)| e.surface.clone())
            .collect();
        Ok(distinct.into_iter().collect())
    }

    async fn settings(
        &self,
        user_id: &str,
    ) -> anyhow::Result<BTreeMap<String, SettingRow>> {
        #[cfg(test)]
        if self
            .fail_next_settings_read
            .swap(false, std::sync::atomic::Ordering::Relaxed)
        {
            anyhow::bail!("Settings unavailable");
        }
        let inner = self.inner.lock().unwrap();
        // Group this user's leaves by top-level key, reassemble each.
        let mut groups: BTreeMap<String, Vec<Leaf>> = BTreeMap::new();
        for ((u, leaf_key), leaf) in inner.settings.iter() {
            if u == user_id {
                groups
                    .entry(top_key_of(leaf_key).to_string())
                    .or_default()
                    .push(leaf.clone());
            }
        }
        Ok(groups
            .into_iter()
            .map(|(k, leaves)| {
                let row = setting_row_from_leaves(&k, &leaves, 0, 0);
                (k, row)
            })
            .collect())
    }

    async fn put_setting(
        &self,
        user_id: &str,
        key: &str,
        value: serde_json::Value,
        updated_at_ms: i64,
    ) -> anyhow::Result<SettingRow> {
        let leaves = flatten(key, &value).map_err(|e| anyhow::anyhow!(e))?;
        let mut inner = self.inner.lock().unwrap();
        // Top-key-level LWW: the whole object replaces atomically iff its clock
        // is >= the newest stored leaf under this key (leaves move in
        // lockstep).
        let prefix = format!("{key}.");
        let existing: Vec<(String, String)> = inner
            .settings
            .keys()
            .filter(|(u, k)| {
                u == user_id && (k == key || k.starts_with(&prefix))
            })
            .cloned()
            .collect();
        let cur_max_ts = existing
            .iter()
            .map(|k| inner.settings[k].updated_at_ms)
            .max();
        let new_version = existing
            .iter()
            .map(|k| inner.settings[k].version)
            .max()
            .unwrap_or(0)
            + 1;
        let apply = cur_max_ts.map(|t| updated_at_ms >= t).unwrap_or(true);
        if apply {
            for k in &existing {
                inner.settings.remove(k);
            }
            for (leaf_key, val, vtype) in &leaves {
                inner.settings.insert(
                    (user_id.to_string(), leaf_key.clone()),
                    Leaf {
                        key: leaf_key.clone(),
                        value: val.clone(),
                        value_type: (*vtype).to_string(),
                        version: new_version,
                        updated_at_ms,
                    },
                );
            }
        }
        // Reassemble the current (post-write) state under `key` — the winning
        // row.
        let current: Vec<Leaf> = inner
            .settings
            .iter()
            .filter(|((u, k), _)| {
                u == user_id && (k == key || k.starts_with(&prefix))
            })
            .map(|(_, leaf)| leaf.clone())
            .collect();
        Ok(setting_row_from_leaves(
            key,
            &current,
            new_version,
            updated_at_ms,
        ))
    }

    async fn recall(
        &self,
        user: &str,
        key: &str,
        slot: i16,
        record: Option<&str>,
    ) -> anyhow::Result<Vec<String>> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(value) = record {
            inner
                .recall
                .entry((user.into(), key.into(), slot))
                .or_insert_with(|| value.into());
        }
        Ok((0..=10)
            .filter_map(|i| {
                inner.recall.get(&(user.into(), key.into(), i)).cloned()
            })
            .collect())
    }

    async fn playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
    ) -> anyhow::Result<Option<PlaybackPositionRow>> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .playback_positions
            .get(&(user_id.to_string(), episode_key.to_string()))
            .cloned())
    }

    async fn put_playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
        row: PlaybackPositionRow,
    ) -> anyhow::Result<PlaybackPositionRow> {
        let mut inner = self.inner.lock().unwrap();
        let k = (user_id.to_string(), episode_key.to_string());
        match inner.playback_positions.get(&k) {
            Some(cur) if row.updated_at_ms < cur.updated_at_ms => {
                Ok(cur.clone())
            }
            _ => {
                inner.playback_positions.insert(k, row.clone());
                Ok(row)
            }
        }
    }

    async fn drive_token_get(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .drive_tokens
            .get(user_id)
            .cloned())
    }

    async fn drive_token_put(
        &self,
        user_id: &str,
        refresh_token_enc: Vec<u8>,
        google_email: Option<String>,
        scope: &str,
        now_ms: i64,
    ) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        let created_at_ms = inner
            .drive_tokens
            .get(user_id)
            .map(|r| r.created_at_ms)
            .unwrap_or(now_ms);
        inner.drive_tokens.insert(
            user_id.to_string(),
            DriveTokenRow {
                refresh_token_enc,
                google_email,
                confirmed: false,
                scope: scope.to_string(),
                created_at_ms,
                updated_at_ms: now_ms,
            },
        );
        Ok(())
    }

    async fn drive_token_confirm(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>> {
        let mut inner = self.inner.lock().unwrap();
        Ok(inner.drive_tokens.get_mut(user_id).map(|row| {
            row.confirmed = true;
            row.clone()
        }))
    }

    async fn drive_token_delete(&self, user_id: &str) -> anyhow::Result<()> {
        self.inner.lock().unwrap().drive_tokens.remove(user_id);
        Ok(())
    }

    async fn oauth_state_put(
        &self,
        state: &str,
        user_id: &str,
        pkce_verifier: &str,
        now_ms: i64,
    ) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        inner
            .oauth_states
            .retain(|_, row| now_ms - row.created_at_ms <= OAUTH_STATE_TTL_MS);
        inner.oauth_states.insert(
            state.to_string(),
            OauthStateRow {
                user_id: user_id.to_string(),
                pkce_verifier: pkce_verifier.to_string(),
                created_at_ms: now_ms,
            },
        );
        Ok(())
    }

    async fn oauth_state_take(
        &self,
        state: &str,
    ) -> anyhow::Result<Option<OauthStateRow>> {
        Ok(self.inner.lock().unwrap().oauth_states.remove(state))
    }

    async fn poster_get(
        &self,
        show_key: &str,
    ) -> anyhow::Result<Option<PosterRow>> {
        Ok(self.inner.lock().unwrap().posters.get(show_key).cloned())
    }

    async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()> {
        self.inner
            .lock()
            .unwrap()
            .posters
            .insert(row.show_key.clone(), row);
        Ok(())
    }

    async fn api_keys(
        &self,
        user_id: &str,
        provider: Option<&str>,
    ) -> anyhow::Result<Vec<ApiKeyRow>> {
        let inner = self.inner.lock().unwrap();
        let mut out: Vec<ApiKeyRow> = inner
            .api_keys
            .iter()
            .filter(|(u, row)| {
                u == user_id && provider.is_none_or(|p| row.provider == p)
            })
            .map(|(_, row)| row.clone())
            .collect();
        // Stable sort: same-instant keys keep insertion order.
        out.sort_by_key(|row| row.created_at_ms);
        Ok(out)
    }

    async fn api_key_put(
        &self,
        user_id: &str,
        row: ApiKeyRow,
        caps: KeyCaps,
    ) -> anyhow::Result<bool> {
        // One lock across count and push, which is what makes it atomic.
        let mut inner = self.inner.lock().unwrap();
        let held = inner.api_keys.iter().filter(|(u, _)| u == user_id);
        let total = held.clone().count();
        let same = held.filter(|(_, r)| r.provider == row.provider).count();
        if same >= caps.per_provider || total >= caps.total {
            return Ok(false);
        }
        inner.api_keys.push((user_id.to_string(), row));
        Ok(true)
    }

    async fn api_key_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool> {
        let mut inner = self.inner.lock().unwrap();
        let before = inner.api_keys.len();
        inner
            .api_keys
            .retain(|(u, row)| !(u == user_id && row.id == id));
        Ok(inner.api_keys.len() < before)
    }

    async fn chat_session_put(
        &self,
        user_id: &str,
        mut row: ChatSessionRow,
    ) -> anyhow::Result<ChatWrite<()>> {
        let mut inner = self.inner.lock().unwrap();
        // Mirrors the Postgres `GREATEST`: part_count never goes down, so a
        // re-plan that rewrites the head cannot strand the turns already
        // appended.
        if let Some((_, existing)) = inner
            .chat_sessions
            .iter()
            .find(|(u, r)| u == user_id && r.id == row.id)
        {
            if existing.deleted_at_ms.is_some() {
                return Ok(ChatWrite::Deleted);
            }
            row.part_count = row.part_count.max(existing.part_count);
            // As the Postgres upsert does: a scene keeps the language and the
            // start it was created with. The two used to differ here, so a
            // test against this store passed what Postgres did not do.
            row.lang = existing.lang.clone();
            row.started_at_ms = existing.started_at_ms;
        }
        inner
            .chat_sessions
            .retain(|(u, r)| !(u == user_id && r.id == row.id));
        row.deleted_at_ms = None;
        inner.chat_sessions.push((user_id.to_string(), row));
        Ok(ChatWrite::Done(()))
    }

    async fn chat_session_append(
        &self,
        user_id: &str,
        id: &str,
        turn: ChatTurnUpdate,
    ) -> anyhow::Result<ChatWrite<ChatSessionRow>> {
        let mut inner = self.inner.lock().unwrap();
        let Some((_, row)) = inner
            .chat_sessions
            .iter_mut()
            .find(|(u, r)| u == user_id && r.id == id)
        else {
            return Ok(ChatWrite::Missing);
        };
        if row.deleted_at_ms.is_some() {
            row.part_count = row.part_count.max(turn.part_count);
            return Ok(ChatWrite::Deleted);
        }
        row.covered_lemmas = turn.covered_lemmas;
        row.turn_count = turn.turn_count;
        row.outcome = turn.outcome;
        row.part_count = row.part_count.max(turn.part_count);
        row.ended_at_ms = turn.ended_at_ms;
        row.updated_at_ms = turn.updated_at_ms;
        Ok(ChatWrite::Done(row.clone()))
    }

    async fn chat_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
    ) -> anyhow::Result<Vec<ChatSessionRow>> {
        let inner = self.inner.lock().unwrap();
        let mut out: Vec<ChatSessionRow> = inner
            .chat_sessions
            .iter()
            .filter(|(u, r)| {
                u == user_id
                    && r.deleted_at_ms.is_none()
                    && lang.is_none_or(|l| r.lang == l)
            })
            .map(|(_, r)| r.clone())
            .collect();
        out.sort_by(|a, b| {
            b.started_at_ms.cmp(&a.started_at_ms).then(a.id.cmp(&b.id))
        });
        Ok(out)
    }

    async fn chat_session(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<Option<ChatSessionRow>> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .chat_sessions
            .iter()
            .find(|(u, r)| u == user_id && r.id == id)
            .map(|(_, r)| r.clone()))
    }

    async fn chat_session_tombstone(
        &self,
        user_id: &str,
        id: &str,
        at_ms: i64,
    ) -> anyhow::Result<Option<ChatSessionRow>> {
        let mut inner = self.inner.lock().unwrap();
        let Some((_, row)) = inner
            .chat_sessions
            .iter_mut()
            .find(|(u, r)| u == user_id && r.id == id)
        else {
            return Ok(None);
        };
        row.deleted_at_ms = row.deleted_at_ms.or(Some(at_ms));
        row.title.clear();
        row.goal.clear();
        row.target_lemmas.clear();
        row.covered_lemmas.clear();
        Ok(Some(row.clone()))
    }

    async fn api_key_mark_exhausted(
        &self,
        user_id: &str,
        id: &str,
        until_ms: i64,
    ) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        for (u, row) in inner.api_keys.iter_mut() {
            if u == user_id && row.id == id {
                row.exhausted_until_ms = until_ms;
            }
        }
        Ok(())
    }

    async fn subtitle_upload_put(
        &self,
        user_id: &str,
        row: SubtitleUploadRow,
    ) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        // Same REPLACE semantics as Pg's composite-PK upsert.
        inner.subtitle_uploads.retain(|(u, r)| {
            !(u == user_id
                && r.lang == row.lang
                && r.tmdb_id == row.tmdb_id
                && r.season_number == row.season_number
                && r.episode_number == row.episode_number)
        });
        inner.subtitle_uploads.push((user_id.to_string(), row));
        Ok(())
    }

    async fn subtitle_upload_get(
        &self,
        user_id: &str,
        lang: &str,
        tmdb_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> anyhow::Result<Option<SubtitleUploadRow>> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .subtitle_uploads
            .iter()
            .find(|(u, r)| {
                u == user_id
                    && r.lang == lang
                    && r.tmdb_id == tmdb_id
                    && r.season_number == season_number
                    && r.episode_number == episode_number
            })
            .map(|(_, r)| r.clone()))
    }

    async fn simulation_put(
        &self,
        user_id: &str,
        row: ShowSimulationRow,
        genres: &[String],
        gains: &[SimGainRow],
    ) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().unwrap();
        // Same REPLACE semantics as Pg: the unique
        // (user, lang, tmdb, media_type, season, watch_glossed) tuple evicts
        // the old row and, with it, its embedded children. Glossing is part
        // of the key — a glossed and an unglossed run are different
        // simulations, so re-running one must not disturb the other.
        // `unwrap_or(-1)` mirrors the Postgres index's
        // `COALESCE(season_number, -1)` (SV-48) — two films (both `None`)
        // must collide on rerun the same way two runs of the same season do.
        inner.simulations.retain(|(u, r, _, _)| {
            !(u == user_id
                && r.lang == row.lang
                && r.tmdb_id == row.tmdb_id
                && r.media_type == row.media_type
                && r.season_number.unwrap_or(-1)
                    == row.season_number.unwrap_or(-1)
                && r.watch_glossed == row.watch_glossed)
        });
        let mut gains = gains.to_vec();
        gains.sort_by(|a, b| a.lemma.cmp(&b.lemma));
        inner.simulations.push((
            user_id.to_string(),
            row,
            genres.to_vec(),
            gains,
        ));
        Ok(())
    }

    async fn simulations(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>> {
        let inner = self.inner.lock().unwrap();
        let mut out: Vec<(ShowSimulationRow, Vec<String>)> = inner
            .simulations
            .iter()
            .filter(|(u, r, _, _)| u == user_id && r.lang == lang)
            .map(|(_, r, genres, _)| (r.clone(), genres.clone()))
            .collect();
        out.sort_by(|a, b| {
            b.0.created_at_ms
                .cmp(&a.0.created_at_ms)
                .then_with(|| a.0.id.cmp(&b.0.id))
        });
        Ok(out)
    }

    async fn simulation_get(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<SavedSimulation> {
        let inner = self.inner.lock().unwrap();
        Ok(inner
            .simulations
            .iter()
            .find(|(u, r, _, _)| u == user_id && r.id == id)
            .map(|(_, r, genres, gains)| {
                (r.clone(), genres.clone(), gains.clone())
            }))
    }

    async fn simulation_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool> {
        let mut inner = self.inner.lock().unwrap();
        let before = inner.simulations.len();
        inner
            .simulations
            .retain(|(u, r, _, _)| !(u == user_id && r.id == id));
        Ok(inner.simulations.len() < before)
    }
}

// ── Postgres store (deployment) ─────────────────────────────────────────────

/// Every Postgres migration, in apply order: `(filename, SQL)`.
///
/// The SQL is embedded at COMPILE time — the deployed container has no
/// `migrations/` directory — so a file that exists on disk but is missing from
/// this list simply never runs. That failure is silent and only shows up in
/// production as "relation does not exist" on the first request that touches
/// the new table. `all_migration_files_are_embedded` guards it.
///
/// Deliberately one list rather than a sequence of `include_str!` calls inside
/// `migrate`: a second list would need the same guarding, and two lists drift.
///
/// Gated because the only non-test consumer is the postgres store: without
/// this, a default `cargo check` calls it dead code, and acting on that
/// warning would silently break the deployed image, which builds
/// `--features postgres`.
#[cfg(any(feature = "postgres", test))]
const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init.sql", include_str!("../migrations/0001_init.sql")),
    (
        "0002_drive.sql",
        include_str!("../migrations/0002_drive.sql"),
    ),
    (
        "0003_settings_kv.sql",
        include_str!("../migrations/0003_settings_kv.sql"),
    ),
    (
        "0004_encounters_glossed.sql",
        include_str!("../migrations/0004_encounters_glossed.sql"),
    ),
    (
        "0005_engagement_sessions.sql",
        include_str!("../migrations/0005_engagement_sessions.sql"),
    ),
    (
        "0006_show_posters.sql",
        include_str!("../migrations/0006_show_posters.sql"),
    ),
    // SV-20 authored this as 0005, colliding with SV-21's engagement_sessions —
    // the two branches never saw each other. Renumbered on merge, which is safe
    // because every migration here is idempotent — a rename before a database
    // has recorded the old name under the `schema_migrations` ledger (see
    // `migrate`, below) just applies it once under the new one instead.
    (
        "0007_review.sql",
        include_str!("../migrations/0007_review.sql"),
    ),
    (
        "0008_show_selector.sql",
        include_str!("../migrations/0008_show_selector.sql"),
    ),
    (
        "0009_simulation_seeded.sql",
        include_str!("../migrations/0009_simulation_seeded.sql"),
    ),
    (
        "0010_simulation_glossing_identity.sql",
        include_str!("../migrations/0010_simulation_glossing_identity.sql"),
    ),
    (
        "0011_engagement_speech.sql",
        include_str!("../migrations/0011_engagement_speech.sql"),
    ),
    (
        "0012_subtitle_uploads.sql",
        include_str!("../migrations/0012_subtitle_uploads.sql"),
    ),
    // Replaces the original 0013, which ADDed these columns (the short-lived
    // v0.37.0 recall-delta headline) — see the migration file's comment.
    (
        "0013_drop_simulation_recall_deltas.sql",
        include_str!("../migrations/0013_drop_simulation_recall_deltas.sql"),
    ),
    // The materialised Level-2 projection (SV-26). A cache: both tables are
    // derivable from the event log and safe to TRUNCATE.
    (
        "0014_lemma_state.sql",
        include_str!("../migrations/0014_lemma_state.sql"),
    ),
    // Replaces 0014's JSONB columns with real relational structure. Safe to
    // drop-and-recreate: these tables are a cache, rebuilt from the log.
    (
        "0015_lemma_state_normalized.sql",
        include_str!("../migrations/0015_lemma_state_normalized.sql"),
    ),
    // Bucket-ENTRY instants, so "words gained since T" stops needing the whole
    // event log at four past cutoffs.
    (
        "0016_lemma_state_bucket_entries.sql",
        include_str!("../migrations/0016_lemma_state_bucket_entries.sql"),
    ),
    // A form may keep several example lines, so lemma_form's key moves off
    // `surface` onto `position` (SV-40). No data change — see the file.
    (
        "0017_lemma_form_multiple_lines.sql",
        include_str!("../migrations/0017_lemma_form_multiple_lines.sql"),
    ),
    // How a reviewed card was chosen (SV-23): the exploration slice is only
    // useful if its ratings can be told apart from the ones the scheduler
    // picked using the beliefs under test.
    (
        "0018_review_selection.sql",
        include_str!("../migrations/0018_review_selection.sql"),
    ),
    // How long a hover label was actually READ (2026-08-18) — the measurement
    // that lets Level 2 read a held reveal as a partial "Again" without
    // re-reading every accidental cursor crossing in the existing log as one.
    (
        "0019_hover_dwell.sql",
        include_str!("../migrations/0019_hover_dwell.sql"),
    ),
    // Films join the watchlist (SV-48): a `media_type` discriminator joins
    // the identity, and `season_number` — meaningless for a film — becomes
    // nullable. See the file for why the identity moves from a UNIQUE
    // constraint to a COALESCE-backed index.
    (
        "0020_media_simulations.sql",
        include_str!("../migrations/0020_media_simulations.sql"),
    ),
    (
        "0021_targets.sql",
        include_str!("../migrations/0021_targets.sql"),
    ),
    (
        "0022_watch_review.sql",
        include_str!("../migrations/0022_watch_review.sql"),
    ),
    (
        "0023_watch_review_context.sql",
        include_str!("../migrations/0023_watch_review_context.sql"),
    ),
    (
        "0024_watch_review_actions.sql",
        include_str!("../migrations/0024_watch_review_actions.sql"),
    ),
    (
        "0025_watch_review_known.sql",
        include_str!("../migrations/0025_watch_review_known.sql"),
    ),
    // Per-episode resume points (SV-59 follow-up): mutable LWW, not events.
    (
        "0026_playback_positions.sql",
        include_str!("../migrations/0026_playback_positions.sql"),
    ),
    // SV-10's four were authored as 0021–0024 and collided with SV-49's
    // 0021–0025 — the two branches never saw each other. Renumbered on rebase,
    // as 0005 → 0007 was: every one is `IF NOT EXISTS` DDL, so a database that
    // recorded the old name in `schema_migrations` just applies it once more,
    // harmlessly, under the new one. Shifted by one again when main's SV-59
    // took 0026 for playback positions: 0026–0032 became 0027–0033.
    //
    // Bring-your-own LLM keys (SV-10): a marker for rows whose `key_value` is
    // ciphertext. Additive with a DEFAULT, so an older cloud reads a migrated
    // database unchanged.
    (
        "0026_review_pipeline.sql",
        include_str!("../migrations/0026_review_pipeline.sql"),
    ),
    (
        "0027_api_keys_sealed.sql",
        include_str!("../migrations/0027_api_keys_sealed.sql"),
    ),
    // Which model a user's own provider key is spent on (SV-10). Nullable, so
    // "my billing, savi's model choice" is the default posture.
    (
        "0027_review_knowledge_revision.sql",
        include_str!("../migrations/0027_review_knowledge_revision.sql"),
    ),
    (
        "0028_api_keys_model.sql",
        include_str!("../migrations/0028_api_keys_model.sql"),
    ),
    // Saved situation-practice scenes (SV-10). Metadata only — the transcript
    // lives in object storage; see the file for why this is not an event table.
    (
        "0028_review_word_corrections.sql",
        include_str!("../migrations/0028_review_word_corrections.sql"),
    ),
    (
        "0029_chat_sessions.sql",
        include_str!("../migrations/0029_chat_sessions.sql"),
    ),
    // Per-turn transcript objects (SV-10).
    (
        "0029_review_worker_health.sql",
        include_str!("../migrations/0029_review_worker_health.sql"),
    ),
    (
        "0030_chat_session_parts.sql",
        include_str!("../migrations/0030_chat_session_parts.sql"),
    ),
    (
        "0030_review_content_manifests.sql",
        include_str!("../migrations/0030_review_content_manifests.sql"),
    ),
    (
        "0031_review_analysis_budget.sql",
        include_str!("../migrations/0031_review_analysis_budget.sql"),
    ),
    (
        "0031_rls_chat_sessions_api_keys.sql",
        include_str!("../migrations/0031_rls_chat_sessions_api_keys.sql"),
    ),
    (
        "0032_chat_session_tombstones.sql",
        include_str!("../migrations/0032_chat_session_tombstones.sql"),
    ),
    (
        "0033_lemma_scene_lapse.sql",
        include_str!("../migrations/0033_lemma_scene_lapse.sql"),
    ),
    (
        "0034_reading_documents.sql",
        include_str!("../migrations/0034_reading_documents.sql"),
    ),
    (
        "0034_review_view_revision.sql",
        include_str!("../migrations/0034_review_view_revision.sql"),
    ),
    (
        "0035_reading_review_sources.sql",
        include_str!("../migrations/0035_reading_review_sources.sql"),
    ),
    (
        "0035_watch_review_shelf.sql",
        include_str!("../migrations/0035_watch_review_shelf.sql"),
    ),
    (
        "0036_drop_legacy_shelf_dirty.sql",
        include_str!("../migrations/0036_drop_legacy_shelf_dirty.sql"),
    ),
    (
        "0036_review_job_read_model.sql",
        include_str!("../migrations/0036_review_job_read_model.sql"),
    ),
    (
        "0037_watch_review_shelf_pending.sql",
        include_str!("../migrations/0037_watch_review_shelf_pending.sql"),
    ),
    (
        "0038_watch_review_shelf_episode.sql",
        include_str!("../migrations/0038_watch_review_shelf_episode.sql"),
    ),
    (
        "0039_watch_review_shelf_known.sql",
        include_str!("../migrations/0039_watch_review_shelf_known.sql"),
    ),
    (
        "0040_watch_review_actions_item_seq.sql",
        include_str!("../migrations/0040_watch_review_actions_item_seq.sql"),
    ),
    (
        "0041_review_index_json.sql",
        include_str!("../migrations/0041_review_index_json.sql"),
    ),
    (
        "0042_review_point.sql",
        include_str!("../migrations/0042_review_point.sql"),
    ),
    (
        "0043_review_source_text.sql",
        include_str!("../migrations/0043_review_source_text.sql"),
    ),
    (
        "0044_review_reading_sources.sql",
        include_str!("../migrations/0044_review_reading_sources.sql"),
    ),
    (
        "0045_episode_recall.sql",
        include_str!("../migrations/0045_episode_recall.sql"),
    ),
];

#[cfg(feature = "postgres")]
pub use pg::PgStore;

#[cfg(feature = "postgres")]
mod pg {
    use super::*;
    mod shelf {
        include!("watch_shelf_pg.rs");
    }
    // Imported HERE rather than at file scope: the only call site is inside
    // this feature-gated module, so a top-level import reads as dead in a
    // default build and invites exactly the removal that broke the postgres
    // build once already.
    use crate::savi_warn;
    use savi_core::encounter::ActionKind;
    use savi_core::engagement::ActivityKind;
    use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgRow};
    use sqlx::Row;
    use std::str::FromStr;

    /// Supabase Postgres backend. A single `events_seq` sequence stamps both
    /// tables so the pull stream is globally ordered. Idempotency is the
    /// `id` primary key + `ON CONFLICT DO NOTHING`.
    pub struct PgStore {
        pool: PgPool,
    }

    /// Return only affected item IDs; never transfer retired
    /// transcript/analysis blobs.
    async fn retired_ids(
        conn: &mut sqlx::PgConnection,
        user: &str,
        ids: Option<&[String]>,
    ) -> anyhow::Result<HashSet<String>> {
        let match_cue = "replace(j.payload::jsonb->'line'->>'episodeId',':',\
            '_')=replace(public.review_job_label(w.cue->>'episodeId'),':','_') \
            AND j.payload::jsonb->'line'->>'lang'=\
                public.review_job_label(w.cue->>'lang') \
            AND j.payload::jsonb->'line'->>'lineStartMs'=w.cue->>'lineStartMs' \
            AND j.payload::jsonb->'line'->>'lineEndMs'=w.cue->>'lineEndMs' \
            AND md5(j.payload::jsonb->'line'->>'lineText')=\
                md5(public.review_job_label(w.cue->>'lineText')) \
            AND j.payload::jsonb->'line'->>'lineText'=\
                public.review_job_label(w.cue->>'lineText') \
            AND COALESCE(public.review_index_json(j.payload)->'line'\
                ->'context','[]'::jsonb)=\
                COALESCE(w.cue->'context','[]'::jsonb)";
        let query = format!(
            "SELECT w.id FROM (SELECT id,user_id, \
             public.review_index_json(payload) AS cue FROM watch_review \
             WHERE user_id=$1 AND ($2::text[] IS NULL OR id=ANY($2))) w \
             WHERE EXISTS(SELECT 1 FROM review_analysis_jobs j WHERE \
             j.user_id=w.user_id AND j.status='superseded' AND {match_cue}) \
             AND NOT EXISTS(SELECT 1 FROM review_analysis_jobs j WHERE \
             j.user_id=w.user_id AND j.status NOT IN ('staged','superseded') \
             AND {match_cue})"
        );
        Ok(sqlx::query_scalar::<_, String>(&query)
            .bind(user)
            .bind(ids)
            .fetch_all(conn)
            .await?
            .into_iter()
            .collect())
    }
    async fn source_retired(
        conn: &mut sqlx::PgConnection,
        user: &str,
        item: &crate::watch_review::WatchItem,
    ) -> anyhow::Result<bool> {
        // A job stored as jsonb cannot contain a NUL in its cue.
        if item.lang.contains('\0')
            || item.episode_id.contains('\0')
            || item.line_text.contains('\0')
            || item.context.iter().any(|s| s.contains('\0'))
        {
            return Ok(false);
        }
        let cue = serde_json::json!({
            "lang":item.lang,
            "episodeId":item.episode_id.replace(':',"_"),
            "lineStartMs":item.line_start_ms,
            "lineEndMs":item.line_end_ms,
            "lineText":item.line_text,
            "context":item.context
        });
        let value: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM \
            review_analysis_jobs j WHERE user_id=$1 AND status='superseded' \
            AND replace(payload::jsonb->'line'->>'episodeId',':',\
            '_')=$2::jsonb->>'episodeId' AND \
            payload::jsonb->'line'->>'lineStartMs'=$2::jsonb->>'lineStartMs' \
            AND \
            md5(payload::jsonb->'line'->>'lineText')=md5($2::jsonb->>'lineText'\
            ) AND payload::jsonb->'line'->>'lineText'=$2::jsonb->>'lineText' \
            AND payload::jsonb->'line'->>'lang'=$2::jsonb->>'lang' AND \
            payload::jsonb->'line'->>'lineEndMs'=$2::jsonb->>'lineEndMs' AND \
            COALESCE(payload::jsonb->'line'->'context',\
            '[]'::jsonb)=$2::jsonb->'context') AND NOT EXISTS(SELECT 1 FROM \
            review_analysis_jobs j WHERE user_id=$1 AND status NOT IN \
            ('staged','superseded') AND \
            replace(payload::jsonb->'line'->>'episodeId',':',\
            '_')=$2::jsonb->>'episodeId' AND \
            payload::jsonb->'line'->>'lineStartMs'=$2::jsonb->>'lineStartMs' \
            AND \
            md5(payload::jsonb->'line'->>'lineText')=md5($2::jsonb->>'lineText'\
            ) AND payload::jsonb->'line'->>'lineText'=$2::jsonb->>'lineText' \
            AND payload::jsonb->'line'->>'lang'=$2::jsonb->>'lang' AND \
            payload::jsonb->'line'->>'lineEndMs'=$2::jsonb->>'lineEndMs' AND \
            COALESCE(payload::jsonb->'line'->'context',\
            '[]'::jsonb)=$2::jsonb->'context')",
        )
        .bind(user)
        .bind(cue.to_string())
        .fetch_one(conn)
        .await?;
        Ok(value)
    }
    async fn word_knowledge(
        conn: &mut sqlx::PgConnection,
        user: &str,
        forms: &[String],
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
        let rows = sqlx::query(
            "SELECT DISTINCT ON (lemma) \
             id,lemma,kind,source,occurred_at_ms FROM learning_actions WHERE \
             user_id=$1 AND lang='ja' AND kind IN \
             ('marked_known','target_dismissed_known','mined','flagged') AND \
             (cardinality($2::text[])=0 OR lemma=ANY($2)) ORDER BY \
             lemma,occurred_at_ms DESC,id DESC",
        )
        .bind(user)
        .bind(forms)
        .fetch_all(conn)
        .await?;
        Ok(rows
            .iter()
            .filter_map(|r| {
                crate::review_pipeline::word_evidence(
                    r.get("id"),
                    r.get("lemma"),
                    r.get("kind"),
                    r.get("source"),
                    r.get("occurred_at_ms"),
                )
            })
            .collect())
    }

    impl PgStore {
        async fn review_rows(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            let rows = sqlx::query(
                "SELECT payload,due_at_ms,dismissed FROM \
                 watch_review WHERE user_id=$1 ORDER BY due_at_ms",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?;
            let mut items: Vec<crate::watch_review::WatchItem> = rows
                .iter()
                .map(|r| -> anyhow::Result<_> {
                    let mut item =
                        serde_json::from_str::<crate::watch_review::WatchItem>(
                            r.get::<&str, _>("payload"),
                        )?;
                    item.due_at_ms = r.get("due_at_ms");
                    item.dismissed = r.get("dismissed");
                    Ok(item)
                })
                .collect::<anyhow::Result<_>>()?;
            let raw: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM \
                 watch_review_actions WHERE user_id=$1 ORDER BY seq",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?;
            let actions = raw
                .iter()
                .map(|r| serde_json::from_str(r))
                .collect::<Result<Vec<_>, _>>()?;
            crate::watch_review::fold_actions(&mut items, &actions);
            Ok(items)
        }

        /// A store whose pool holds at most ONE connection — for tests.
        ///
        /// The pooler's cap is on TOTAL clients across every process, and
        /// `#[tokio::test]` gives each test its own runtime, so a shared pool
        /// is not an option (its background tasks would die with the first
        /// runtime to finish). Each test therefore connects for itself, and
        /// `max_connections(5)` × N tests in parallel blows the cap: at eight
        /// tests that is forty clients against a limit of fifteen, and the
        /// tests that lose fail with errors about whatever they were doing
        /// rather than about connections.
        ///
        /// One apiece keeps the whole suite under the cap with room for a dev
        /// server alongside. Tests are sequential inside themselves, so a
        /// single connection costs them nothing.
        pub async fn connect_for_tests(
            database_url: &str,
        ) -> anyhow::Result<Self> {
            Self::connect_with_pool_size(database_url, 1).await
        }

        /// Supabase's pooler caps TOTAL clients (session mode: `pool_size` 15,
        /// shared across every process pointing at it). sqlx defaults to 10, so
        /// one server plus one `cargo test` run is already 20 and the pooler
        /// starts refusing connections outright:
        ///
        ///   `(EMAXCONNSESSION) max clients reached in session mode`
        ///
        /// which surfaces as unrelated 500s on whichever request loses the
        /// race. Budget ALL replicas and rollout/preview headroom together.
        /// Three connections per instance is the conservative default; explicit
        /// overrides must be validated against the deployment budget.
        pub async fn connect(database_url: &str) -> anyhow::Result<Self> {
            let max = std::env::var("SAVI_DB_MAX_CONNECTIONS")
                .unwrap_or_else(|_| "3".into())
                .parse::<u32>()
                .map_err(|_| {
                    anyhow::anyhow!(
                        "SAVI_DB_MAX_CONNECTIONS must be an integer from 1 to 5"
                    )
                })?;
            anyhow::ensure!(
                (1..=5).contains(&max),
                "SAVI_DB_MAX_CONNECTIONS must be from 1 to 5"
            );
            Self::connect_with_pool_size(database_url, max).await
        }

        async fn connect_with_pool_size(
            database_url: &str,
            max_connections: u32,
        ) -> anyhow::Result<Self> {
            // Supabase's transaction-mode pooler multiplexes server backends,
            // which breaks sqlx's assumption that a prepared statement persists
            // on "its" connection. `statement_cache_capacity(0)` stops sqlx
            // from caching prepared statements, so it never relies on one still
            // existing server-side — which is what makes the per-operation
            // `DEALLOCATE ALL` (see `deallocate_all`) safe rather than a source
            // of "prepared statement does not exist" cache-staleness errors.
            let role = std::env::var("SAVI_DB_APPLICATION_NAME")
                .unwrap_or_else(|_| "savi-cloud".into());
            let name: String = role
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
                .take(60)
                .collect();
            let opts = PgConnectOptions::from_str(database_url)?
                .statement_cache_capacity(0)
                .application_name(&name);
            crate::savi_info!(
                "db_pool max_connections={} acquire_timeout_ms=30000 \
                     application={}",
                max_connections,
                name
            );
            // The pooler counts a connection sitting idle in our pool exactly
            // like a busy one, and sqlx keeps idle ones for ten minutes. A
            // burst — a full fold takes four at once — left every instance
            // holding its five long after it went quiet, so a few instances
            // and a dev server reached fifteen with almost nothing running.
            // Thirty seconds outlasts a burst and then hands them back.
            let pool = PgPoolOptions::new()
                .max_connections(max_connections)
                .idle_timeout(std::time::Duration::from_secs(30))
                .acquire_timeout(std::time::Duration::from_secs(30))
                .connect_with(opts)
                .await?;
            Ok(Self { pool })
        }

        pub fn start_review_shelf_backfill(&self) {
            shelf::start_backfill(self.pool.clone());
        }

        /// Apply any migrations this database has not seen.
        ///
        /// Previously every migration ran on EVERY startup. That is why each
        /// file is written idempotently — and it cost 16 DDL round trips per
        /// instance start, which locally (laptop → Supabase) is ~55 s and made
        /// the live test suite slow enough that it stopped being run. Three
        /// bugs reached production through SQL that "had a test".
        ///
        /// A ledger makes the steady state a single SELECT. On a database that
        /// predates the ledger the table is empty, so everything re-runs once —
        /// harmless, because they are all idempotent — and is recorded.
        ///
        /// Concurrency: Cloud Run can start several instances at once, and
        /// concurrent DDL on the same objects serializes on ACCESS EXCLUSIVE
        /// locks at best and deadlocks at worst. A session-level advisory lock
        /// makes one instance migrate while the others wait, then find nothing
        /// to do. The constant is arbitrary but must never change.
        pub async fn migrate(&self) -> anyhow::Result<()> {
            use sqlx::Executor;
            use std::time::Duration;
            use tokio::time::{sleep, Instant};

            // "SAVI MIGR" + version
            const MIGRATION_LOCK: i64 = 0x5A56_4D49_4752_0001;

            let mut conn = self.pool.acquire().await?;
            // A blocking lock holds a snapshot that CREATE INDEX CONCURRENTLY
            // may need to drain. Finish each attempt in its own transaction.
            let until = Instant::now() + Duration::from_secs(120);
            while !sqlx::query_scalar::<_, bool>(
                "SELECT pg_try_advisory_lock($1)",
            )
            .bind(MIGRATION_LOCK)
            .persistent(false)
            .fetch_one(&mut *conn)
            .await?
            {
                anyhow::ensure!(
                    Instant::now() < until,
                    "timed out waiting for the migration lock"
                );
                sleep(Duration::from_millis(250)).await;
            }

            let result = async {
                // Executor returns a boxed Send future, including for DDL
                // batches that must use PostgreSQL's simple query protocol.
                conn.execute(sqlx::raw_sql(
                    "CREATE TABLE IF NOT EXISTS schema_migrations (
                         name          TEXT PRIMARY KEY,
                         applied_at_ms BIGINT NOT NULL
                     )",
                ))
                .await?;

                let applied: std::collections::HashSet<String> =
                    sqlx::query_scalar::<_, String>(
                        "SELECT name FROM \
                         schema_migrations",
                    )
                    .fetch_all(&mut *conn)
                    .await?
                    .into_iter()
                    .collect();

                for (name, sql) in super::MIGRATIONS {
                    if applied.contains(*name) {
                        continue;
                    }
                    const ONLINE_INDEX: &str =
                        "CREATE INDEX CONCURRENTLY IF NOT EXISTS ";
                    if let Some(ddl) = sql.strip_prefix(ONLINE_INDEX) {
                        // An interrupted build can leave an invalid index.
                        // IF NOT EXISTS alone would mark it as complete.
                        let index = ddl
                            .split_whitespace()
                            .next()
                            .expect("index name in embedded migration");
                        let invalid: bool = sqlx::query_scalar(
                            "SELECT EXISTS (SELECT 1 FROM pg_index
                             WHERE indexrelid=to_regclass($1)
                             AND NOT indisvalid)",
                        )
                        .bind(index)
                        .fetch_one(&mut *conn)
                        .await?;
                        if invalid {
                            conn.execute(sqlx::raw_sql(&format!(
                                "DROP INDEX CONCURRENTLY {index}"
                            )))
                            .await?;
                        }
                    }
                    conn.execute(sqlx::raw_sql(sql)).await.map_err(|e| {
                        anyhow::anyhow!(
                            "migration {name} failed: \
                             {e}"
                        )
                    })?;
                    // Recorded only after it succeeded, so a failure part-way
                    // through leaves it un-recorded and it is retried next
                    // start rather than silently skipped.
                    sqlx::query(
                        "INSERT INTO schema_migrations (name, applied_at_ms) \
                         VALUES ($1, $2)
                         ON CONFLICT (name) DO NOTHING",
                    )
                    .bind(*name)
                    .bind(savi_core::event::now_ms())
                    .execute(&mut *conn)
                    .await?;
                }
                Ok::<(), anyhow::Error>(())
            }
            .await;

            // Released explicitly rather than on connection drop, so a pooled
            // connection never carries the lock back into the pool.
            sqlx::query("SELECT pg_advisory_unlock($1)")
                .bind(MIGRATION_LOCK)
                .execute(&mut *conn)
                .await?;
            result
        }

        /// Drop any prepared statements left on the connection's backend.
        /// Supabase's transaction pooler multiplexes server backends, so sqlx's
        /// named prepared statements leak across runs and collide ("sqlx_s_N
        /// already exists"). `DEALLOCATE ALL` runs over the SIMPLE protocol (no
        /// Parse, so it can't itself collide) and wipes the slate. Called at
        /// the start of each operation; the pool hands sequential calls the
        /// same (MRU) connection, so the just-cleared backend carries into the
        /// queries that follow.
        async fn deallocate_all(&self) -> anyhow::Result<()> {
            sqlx::raw_sql("DEALLOCATE ALL").execute(&self.pool).await?;
            Ok(())
        }

        /// The one rollup query behind both `sessions_rolled_up` and
        /// `sessions_rolled_up_by_source_prefix`; `source_prefix` is the
        /// only difference between them, so it is one statement, not two.
        async fn rolled_up_query(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
            bucket_ms: i64,
            source_prefix: Option<&str>,
        ) -> anyhow::Result<Vec<EngagementSession>> {
            self.deallocate_all().await?;
            // The whole point: Postgres returns one row per
            // (bucket, kind, source) instead of every session. Folding was
            // never the cost (21ms for 200k rows) — moving them was.
            //
            // `lang` is grouped too, so a language-agnostic read still yields
            // rows whose `lang` is truthful rather than an arbitrary member's.
            let rows = sqlx::query(
                // FLOOR division, matching savi-core's `div_euclid` — SQL `/`
                // truncates toward ZERO, which for a negative instant would
                // fold the last bucket of 1969 into the first of 1970. The
                // Rust reference (`roll_up_sessions`) floors, so plain `/`
                // here made the two backends disagree on exactly the case
                // savi-core documents twice. Integer-only, so no float
                // rounding on epoch milliseconds.
                "SELECT started_at_ms - (((started_at_ms % $5) + $5) % $5) AS \
                 bucket_start,
                        kind, lang, source,
                        -- ::bigint because SUM(bigint) yields NUMERIC in
                        -- Postgres (it widens to avoid overflow), and decoding
                        -- NUMERIC as i64 panics. MAX keeps its argument's type,
                        -- so ended_at_ms needs no cast.
                        SUM(engaged_ms)::bigint             AS engaged_ms,
                        MAX(ended_at_ms)                    AS ended_at_ms,
                        SUM(speaking_ms)::bigint            AS speaking_ms,
                        SUM(spoken_token_count)::bigint     AS \
                         spoken_token_count
                 FROM engagement_sessions
                 WHERE user_id = $1
                   AND started_at_ms >= $2 AND started_at_ms < $3
                   AND ($4::text IS NULL OR lang = $4)
                   -- `starts_with(NULL, …)` is NULL, so a prefix never
                   -- matches a source-less row — same as the Rust rule.
                   AND ($6::text IS NULL OR starts_with(source, $6))
                 GROUP BY bucket_start, kind, lang, source
                 ORDER BY bucket_start ASC",
            )
            .bind(user_id)
            .bind(from_ms)
            .bind(to_ms)
            .bind(lang)
            .bind(bucket_ms)
            .bind(source_prefix)
            .fetch_all(&self.pool)
            .await?;

            Ok(rows
                .iter()
                .map(|r| {
                    let started_at_ms: i64 = r.get("bucket_start");
                    // An unknown kind (a row written by a newer deploy)
                    // degrades to the shallowest bucket rather than failing the
                    // whole stats read — same rule as `row_to_session`.
                    let kind_str: String = r.get("kind");
                    let kind = ActivityKind::parse(&kind_str)
                        .unwrap_or(ActivityKind::Ambient);
                    let mut s = EngagementSession::new(
                        kind,
                        r.get("lang"),
                        r.get::<Option<i64>, _>("engaged_ms").unwrap_or(0),
                        r.get("source"),
                    );
                    s.started_at_ms = started_at_ms;
                    s.ended_at_ms = r
                        .get::<Option<i64>, _>("ended_at_ms")
                        .unwrap_or(started_at_ms);
                    // Both-or-neither, matching `sanitize`: SUM over a group
                    // where nobody measured speech is NULL, not 0, so the pair
                    // stays absent rather than claiming zero WPM.
                    let speaking_ms: Option<i64> = r.get("speaking_ms");
                    let tokens: Option<i64> = r.get("spoken_token_count");
                    if let (Some(ms), Some(t)) = (speaking_ms, tokens) {
                        s.speaking_ms = Some(ms);
                        s.spoken_token_count = Some(t);
                    }
                    s
                })
                .collect())
        }
    }

    /// PostgreSQL DataRow frame estimate, excluding other protocol messages,
    /// TLS and pooler overhead. This is NOT a Supabase billed-byte counter.
    fn data_row_bytes(rows: &[sqlx::postgres::PgRow]) -> usize {
        rows.iter()
            .map(|row| {
                7 + row.len() * 4
                    + (0..row.len())
                        .map(|i| {
                            row.try_get_raw(i)
                                .ok()
                                .and_then(|v| {
                                    v.as_bytes().ok().map(|b| b.len())
                                })
                                .unwrap_or(0)
                        })
                        .sum::<usize>()
            })
            .sum()
    }

    fn row_to_encounter(row: &PgRow) -> TokenEncounter {
        TokenEncounter {
            id: row.get("id"),
            lang: row.get("lang"),
            surface: row.get("surface"),
            reading: row.get("reading"),
            pos: row.get("pos"),
            source: row.get("source"),
            encounter_context: savi_core::encounter::EncounterContext::parse(
                row.get::<String, _>("encounter_context").as_str(),
            )
            .unwrap_or_default(),
            gloss: row.get("gloss"),
            hover_dwell_ms: row.get("hover_dwell_ms"),
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_review(row: &PgRow) -> ReviewEvent {
        ReviewEvent {
            id: row.get("id"),
            lang: row.get("lang"),
            lemma: row.get("lemma"),
            sense_key: row.get("sense_key"),
            gloss: row.get("gloss"),
            // Unknown direction strings (a future kind read by an old build)
            // degrade to comprehension rather than failing the read.
            direction: savi_core::review::Direction::parse(
                row.get::<String, _>("direction").as_str(),
            )
            .unwrap_or(savi_core::review::Direction::Comprehension),
            rating: row.get::<i16, _>("rating").clamp(1, 4) as u8,
            // NULL (every row predating SV-23) and any unrecognized value both
            // read as None — "we do not know how this was chosen", which is
            // distinct from "urgency" and must not collapse into it.
            selection: row
                .get::<Option<String>, _>("selection")
                .as_deref()
                .and_then(savi_core::review::Selection::parse),
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_session(row: &PgRow) -> EngagementSession {
        let kind: String = row.get("kind");
        let gloss: Option<String> = row.get("gloss_mode");
        EngagementSession {
            id: row.get("id"),
            // An unknown kind (a row written by a newer deploy) degrades to the
            // shallowest bucket rather than failing the whole stats read.
            kind: ActivityKind::parse(&kind).unwrap_or(ActivityKind::Ambient),
            lang: row.get("lang"),
            source: row.get("source"),
            engaged_ms: row.get("engaged_ms"),
            started_at_ms: row.get("started_at_ms"),
            ended_at_ms: row.get("ended_at_ms"),
            tz_offset_min: row.get("tz_offset_min"),
            speaking_ms: row.get("speaking_ms"),
            spoken_token_count: row.get("spoken_token_count"),
            // Same posture as `kind`: an unknown mode degrades, never fails.
            gloss_mode: gloss
                .as_deref()
                .and_then(savi_core::engagement::GlossMode::parse),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_action(row: &PgRow) -> LearningAction {
        let kind: String = row.get("kind");
        LearningAction {
            id: row.get("id"),
            kind: ActionKind::parse(&kind).unwrap_or(ActionKind::Flagged),
            lang: row.get("lang"),
            lemma: row.get("lemma"),
            pos: row.get("pos"),
            source: row.get("source"),
            interval_days: row.get("interval_days"),
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    impl PgStore {
        /// Measure the link to this database: fixed per-query cost, and row
        /// throughput on the table the Level-2 fold actually reads.
        ///
        /// Not a toy. Every cold Level-2 read transfers the user's whole
        /// encounter history, so this link's throughput — not the query plan,
        /// and not the fold — is what decides whether a cold read completes at
        /// all. A laptop on a bad path to the Supabase pooler has been measured
        /// at ~9 KB/s, which turns a 4.5 MB history into a seven-minute
        /// transfer.
        ///
        /// Returns `(fixed_query_cost, rows_fetched, fetch_duration)`.
        pub async fn measure_link(
            &self,
            sample_rows: i64,
        ) -> anyhow::Result<(std::time::Duration, usize, std::time::Duration)>
        {
            use std::time::Instant;
            // Fixed cost: a trivial query, so the number is round-trip + the
            // per-operation DEALLOCATE ALL, with no payload.
            let mut fixed = std::time::Duration::MAX;
            for _ in 0..3 {
                self.deallocate_all().await?;
                let t = Instant::now();
                sqlx::query_scalar::<_, i32>("SELECT 1")
                    .fetch_one(&self.pool)
                    .await?;
                // best of three — worst is noise
                fixed = fixed.min(t.elapsed());
            }

            self.deallocate_all().await?;
            let t = Instant::now();
            let rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, \
             encounter_context, gloss,
                    hover_dwell_ms, occurred_at_ms, created_at_ms
             FROM token_encounters ORDER BY seq DESC LIMIT $1",
            )
            .bind(sample_rows)
            .fetch_all(&self.pool)
            .await?;
            Ok((fixed, rows.len(), t.elapsed()))
        }

        /// Server-side cost of the delta read's four queries, against the
        /// largest user in the database, with the wall-clock round trip beside
        /// it.
        ///
        /// Diagnostic only — it asserts nothing. The point is the SUBTRACTION:
        /// a query whose `EXPLAIN ANALYZE` execution time is 8ms but whose
        /// round trip is 5s is a wire problem; one where the two match is a
        /// plan problem. The two want opposite fixes, and this project has
        /// twice spent real time guessing which it had.
        ///
        /// `seq > (max - 40)` approximates the delta a warm read actually
        /// issues — a handful of new rows out of tens of thousands, which is
        /// the shape where a plan that satisfies `ORDER BY occurred_at_ms` from
        /// the wrong index stops being free.
        pub async fn explain_delta_read(&self) -> anyhow::Result<String> {
            use std::fmt::Write as _;
            use std::time::Instant;

            self.deallocate_all().await?;
            // The largest user: a plan that is fine on five rows is exactly the
            // plan that falls over on forty thousand.
            let Some((user_id, rows)): Option<(String, i64)> = sqlx::query_as(
                "SELECT user_id, COUNT(*) AS n FROM token_encounters
             GROUP BY user_id ORDER BY n DESC LIMIT 1",
            )
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?
            else {
                return Ok("  no encounters in this database\n".into());
            };
            let lang: String = sqlx::query_scalar(
                "SELECT lang FROM token_encounters WHERE user_id = $1
             GROUP BY lang ORDER BY COUNT(*) DESC LIMIT 1",
            )
            .bind(&user_id)
            .persistent(false)
            .fetch_one(&self.pool)
            .await?;
            let max_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM token_encounters WHERE user_id \
             = \
                 $1 AND lang = $2",
        )
        .bind(&user_id)
        .bind(&lang)
        .persistent(false)
        .fetch_one(&self.pool)
        .await?;
            let after = max_seq - 40;

            let mut out = String::new();
            let _ = writeln!(
                out,
                "  ── delta read plans ──────────────────────────"
            );
            let _ = writeln!(
                out,
                "  user …{} / {lang} / {rows} encounters",
                &user_id[user_id.len().saturating_sub(6)..]
            );
            let _ = writeln!(out, "  simulating a delta from seq > {after}\n");

            let probes: [(&str, &str); 4] = [
            (
                "encounters since seq",
                "SELECT id, lang, surface, reading, pos, source, \
                 encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
                 created_at_ms, seq
                 FROM token_encounters WHERE user_id = $1 AND lang = $2 AND \
                  seq > $3 ORDER BY occurred_at_ms ASC",
            ),
            (
                "actions since seq",
                "SELECT id, kind, lang, lemma, pos, source, interval_days, \
                 occurred_at_ms, created_at_ms, seq
                 FROM learning_actions WHERE user_id = $1 AND lang = $2 AND \
                  seq > $3 ORDER BY occurred_at_ms ASC",
            ),
            (
                "reviews since seq",
                "SELECT id, lang, lemma, sense_key, gloss, direction, rating, \
                 selection, occurred_at_ms, created_at_ms, seq
                 FROM review_events WHERE user_id = $1 AND lang = $2 AND seq > \
                  $3 ORDER BY occurred_at_ms ASC",
            ),
            (
                "three-table COUNT(*)",
                // `$3 * 0` only so this shares the three-bind shape of the
                // others — the count has no seq predicate of its own.
                "SELECT (SELECT COUNT(*) FROM token_encounters WHERE user_id = \
                 $1 AND lang = $2)
                      + (SELECT COUNT(*) FROM learning_actions  WHERE user_id \
                       = $1 AND lang = $2)
                      + (SELECT COUNT(*) FROM review_events     WHERE user_id \
                       = $1 AND lang = $2)
                   + ($3 * 0)",
            ),
        ];

            for (label, sql) in probes {
                let trip = Instant::now();
                let plan: Vec<String> = sqlx::query_scalar(&format!(
                    "EXPLAIN (ANALYZE, BUFFERS) {sql}"
                ))
                .bind(&user_id)
                .bind(&lang)
                .bind(after)
                .persistent(false)
                .fetch_all(&self.pool)
                .await?;
                let trip = trip.elapsed();
                let server: f64 = plan
                    .iter()
                    .find_map(|l| l.trim().strip_prefix("Execution Time:"))
                    .and_then(|l| l.trim().strip_suffix(" ms"))
                    .and_then(|l| l.parse().ok())
                    .unwrap_or(f64::NAN);
                let _ = writeln!(
                out,
                "  {label}\n    round trip {trip:?}, server {server:.1} ms  → \
                     wire {:.0} ms",
                trip.as_secs_f64() * 1000.0 - server
            );
                // The scan line is the one that says whether an index was used.
                for line in plan.iter().filter(|l| {
                    let t = l.trim_start();
                    t.starts_with("->")
                        || t.starts_with("Index")
                        || t.starts_with("Seq")
                        || t.starts_with("Bitmap")
                        || t.starts_with("Sort")
                }) {
                    let _ = writeln!(out, "      {}", line.trim());
                }
            }
            let _ = writeln!(
                out,
                "  ─────────────────────────────────────────────"
            );
            Ok(out)
        }

        /// Delete one user's event log and materialised projection.
        ///
        /// Exists for the live e2e suite, which writes to a REAL database and
        /// must not accumulate rows across runs. Deliberately NOT on the
        /// `Store` trait: the event log is append-only by product design, and
        /// a delete belongs to operations, not to the projection path.
        ///
        /// **Scope is exactly what the e2e tests create** — the three event
        /// streams, engagement sessions, and the lemma_state family. This is
        /// NOT account deletion: settings, drive tokens, API keys and show
        /// simulations are untouched, and calling it that would be a lie a
        /// future reader might rely on.
        ///
        /// Matches `user_id` by EQUALITY, never a prefix or `LIKE` pattern —
        /// a wildcard here could reach a real account whose id merely starts
        /// the same way. The caller passes the exact id it generated.
        pub async fn purge_user_events_and_projection(
            &self,
            user_id: &str,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            let mut tx = self.pool.begin().await?;
            for table in [
                "token_encounters",
                "learning_actions",
                "review_events",
                "engagement_sessions",
                "lemma_state",
                "lemma_sense_state",
                "lemma_form",
                "lemma_exposure_day",
                "lemma_review_day",
                "lemma_scene_lapse",
                "lemma_state_cursor",
            ] {
                sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1"))
                    .bind(user_id)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            Ok(())
        }
    }

    async fn cue_job(
        conn: &mut sqlx::PgConnection,
        user: &str,
        cue: &crate::review_pipeline::Job,
    ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
        sqlx::query(
            "SELECT j.* FROM review_analysis_jobs j WHERE user_id=$1 \
             AND replace(payload::jsonb->'line'->>'episodeId',':','_')=$2 AND \
             payload::jsonb->'line'->>'lineStartMs'=$3 AND \
             md5(payload::jsonb->'line'->>'lineText')=md5($4) AND \
             payload::jsonb->'line'->>'lineText'=$4 AND \
             payload::jsonb->'line'->>'lang'=$5 AND status<>'staged' ORDER BY \
             (status='superseded'), NOT EXISTS(SELECT 1 FROM \
             review_content_manifests m WHERE m.user_id=j.user_id AND \
             m.payload::jsonb->'analysisIds' ? j.id), (id<>$6), id LIMIT 1",
        )
        .bind(user)
        .bind(cue.line.episode_id.replace(':', "_"))
        .bind(cue.line.line_start_ms.to_string())
        .bind(&cue.line.line_text)
        .bind(&cue.line.lang)
        .bind(&cue.id)
        .fetch_optional(conn)
        .await?
        .as_ref()
        .map(review_job_row)
        .transpose()
    }

    fn review_job_row(
        row: &PgRow,
    ) -> anyhow::Result<crate::review_pipeline::Job> {
        let mut j: crate::review_pipeline::Job =
            serde_json::from_str(row.get::<&str, _>("payload"))?;
        j.status = row.get("status");
        j.interested = row.get("interested");
        j.lease = row.get("lease");
        j.attempts = row.get("attempts");
        j.available_at = row.get("available_at");
        Ok(j)
    }

    async fn reconcile_ready(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        job: &crate::review_pipeline::Job,
    ) -> anyhow::Result<()> {
        let Some(row) = sqlx::query(
            "SELECT * FROM review_analysis_jobs \
             WHERE user_id=$1 AND id=$2 AND lease=$3 AND status='ready' \
             FOR UPDATE",
        )
        .bind(&job.user)
        .bind(&job.id)
        .bind(&job.lease)
        .fetch_optional(&mut **tx)
        .await?
        else {
            return Ok(());
        };
        let Some(a) = review_job_row(&row)?.analysis else {
            return Ok(());
        };
        let covered: Vec<_> = a
            .targets
            .iter()
            .filter_map(|t| t.covered_by.clone())
            .collect();
        let raw: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM review_vocabulary \
                 WHERE user_id=$1 AND id=ANY($2)",
        )
        .bind(&job.user)
        .bind(&covered)
        .fetch_all(&mut **tx)
        .await?;
        let mut ids = vec![];
        let mut payloads = vec![];
        for text in raw {
            let mut k: crate::review_pipeline::Knowledge =
                serde_json::from_str(&text)?;
            let before = k.points.len();
            if matches!(
                k.source.as_str(),
                "confirmed" | "established_prior_study"
            ) {
                for t in a
                    .targets
                    .iter()
                    .filter(|t| t.covered_by.as_deref() == Some(&k.id))
                {
                    if !k.points.contains(&t.point.id) {
                        k.points.push(t.point.id.clone());
                    }
                }
            }
            if k.points.len() != before {
                ids.push(k.id.clone());
                payloads.push(serde_json::to_string(&k)?);
            }
        }
        if !ids.is_empty() {
            sqlx::query(
                "UPDATE review_vocabulary v SET payload=u.payload \
                 FROM UNNEST($2::text[],$3::text[]) AS u(id,payload) WHERE \
                 v.user_id=$1 AND v.id=u.id",
            )
            .bind(&job.user)
            .bind(&ids)
            .bind(&payloads)
            .execute(&mut **tx)
            .await?;
        }
        let raw: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM \
             watch_review WHERE user_id=$1 AND \
             md5(public.review_index_json(payload)->>'lineText')=md5($2) AND \
             public.review_index_json(payload)->>'lineText'=$2",
        )
        .bind(&job.user)
        .bind(crate::watch_shelf::db_label(&job.line.line_text))
        .fetch_all(&mut **tx)
        .await?;
        ids.clear();
        payloads.clear();
        for text in raw {
            let mut item: crate::watch_review::WatchItem =
                serde_json::from_str(&text)?;
            if let Some(point) =
                crate::review_pipeline::legacy_point(&item, job, &a)
            {
                item.learning_point = Some(point);
                ids.push(item.id.clone());
                payloads.push(serde_json::to_string(&item)?);
            }
        }
        if !ids.is_empty() {
            sqlx::query(
                "UPDATE watch_review v SET payload=u.payload FROM \
                 UNNEST($2::text[],$3::text[]) AS u(id,payload) WHERE \
                 v.user_id=$1 AND v.id=u.id",
            )
            .bind(&job.user)
            .bind(&ids)
            .bind(&payloads)
            .execute(&mut **tx)
            .await?;
        }
        Ok(())
    }

    #[async_trait]
    impl Store for PgStore {
        async fn watch_context_compare_and_set(
            &self,
            user: &str,
            key: &str,
            previous: Option<&str>,
            payload: &str,
        ) -> anyhow::Result<bool> {
            let now = savi_core::event::now_ms();
            let query = match previous {
                Some(old) => sqlx::query(
                    "UPDATE watch_review_context SET payload=$3, \
                     updated_at_ms=$4 WHERE user_id=$1 AND key=$2 \
                     AND payload=$5",
                )
                .bind(user)
                .bind(key)
                .bind(payload)
                .bind(now)
                .bind(old),
                None => sqlx::query(
                    "INSERT INTO watch_review_context \
                     (user_id,key,payload,updated_at_ms) VALUES ($1,$2,$3,$4) \
                     ON CONFLICT(user_id,key) DO NOTHING",
                )
                .bind(user)
                .bind(key)
                .bind(payload)
                .bind(now),
            };
            Ok(query.execute(&self.pool).await?.rows_affected() == 1)
        }

        async fn reading_list(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<crate::reading::Summary>> {
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT summary FROM \
                 reading_documents WHERE user_id=$1 ORDER BY updated_at_ms \
                 DESC,id",
            )
            .bind(user)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows
                .iter()
                .map(|s| serde_json::from_str(s))
                .collect::<Result<_, _>>()?)
        }
        async fn reading_get(
            &self,
            user: &str,
            id: &str,
        ) -> anyhow::Result<Option<crate::reading::Record>> {
            let row = sqlx::query(
                "SELECT \
                 document,progress,version,updated_at_ms FROM \
                 reading_documents WHERE user_id=$1 AND id=$2",
            )
            .bind(user)
            .bind(id)
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?;
            row.map(|r| {
                Ok(crate::reading::Record {
                    document: serde_json::from_str(r.get("document"))?,
                    progress: serde_json::from_str(r.get("progress"))?,
                    version: r.get("version"),
                    updated_at_ms: r.get("updated_at_ms"),
                })
            })
            .transpose()
        }
        async fn reading_create(
            &self,
            user: &str,
            record: crate::reading::Record,
        ) -> anyhow::Result<(crate::reading::Record, bool)> {
            let n = sqlx::query(
                "INSERT INTO reading_documents(user_id,id,document,summary,\
                progress,\
                 version,updated_at_ms) VALUES($1,$2,$3,$4,$5,1,$6) ON \
                 CONFLICT(user_id,id) DO NOTHING",
            )
            .bind(user)
            .bind(&record.document.id)
            .bind(serde_json::to_string(&record.document)?)
            .bind(serde_json::to_string(&record.summary())?)
            .bind(serde_json::to_string(&record.progress)?)
            .bind(record.updated_at_ms)
            .persistent(false)
            .execute(&self.pool)
            .await?
            .rows_affected();
            let saved = self
                .reading_get(user, &record.document.id)
                .await?
                .ok_or_else(|| anyhow::anyhow!("Reading unavailable"))?;
            Ok((saved, n == 1))
        }
        async fn reading_update(
            &self,
            user: &str,
            id: &str,
            version: i64,
            progress: crate::reading::Progress,
        ) -> anyhow::Result<Option<crate::reading::Record>> {
            let Some(mut row) = self.reading_get(user, id).await? else {
                return Ok(None);
            };
            if row.version != version {
                return Ok(None);
            }
            row.progress = progress;
            row.version += 1;
            row.updated_at_ms = savi_core::event::now_ms();
            let n = sqlx::query(
                "UPDATE reading_documents SET \
                 progress=$1,summary=$2,version=version+1,updated_at_ms=$3 \
                 WHERE user_id=$4 AND id=$5 AND version=$6",
            )
            .bind(serde_json::to_string(&row.progress)?)
            .bind(serde_json::to_string(&row.summary())?)
            .bind(row.updated_at_ms)
            .bind(user)
            .bind(id)
            .bind(version)
            .persistent(false)
            .execute(&self.pool)
            .await?
            .rows_affected();
            Ok(if n == 1 { Some(row) } else { None })
        }

        async fn reading_summary(
            &self,
            user: &str,
            id: &str,
        ) -> anyhow::Result<Option<crate::reading::Summary>> {
            let data: Option<String> = sqlx::query_scalar(
                "SELECT summary FROM reading_documents \
                 WHERE user_id=$1 AND id=$2",
            )
            .bind(user)
            .bind(id)
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?;
            Ok(data.map(|s| serde_json::from_str(&s)).transpose()?)
        }

        async fn reading_checkpoint(
            &self,
            user: &str,
            mut prior: crate::reading::Summary,
            progress: crate::reading::Progress,
        ) -> anyhow::Result<Option<crate::reading::Summary>> {
            let expected = prior.version;
            // Only refresh the preview on a sentence change. Use the
            // same decoder as a full read. PostgreSQL's JSON text
            // extraction rejects valid escaped NULs in imported books.
            if prior.progress.sentence != progress.sentence {
                let Some(mut book) = self.reading_get(user, &prior.id).await?
                else {
                    return Ok(None);
                };
                if book.version != expected {
                    return Ok(None);
                }
                book.progress.sentence = progress.sentence;
                prior.preview = book.summary().preview;
            }
            prior.version += 1;
            prior.updated_at_ms = savi_core::event::now_ms();
            prior.progress = progress;
            let n = sqlx::query(
                "UPDATE reading_documents SET progress=$1,summary=$2,\
                 version=version+1,updated_at_ms=$3 \
                 WHERE user_id=$4 AND id=$5 AND version=$6",
            )
            .bind(serde_json::to_string(&prior.progress)?)
            .bind(serde_json::to_string(&prior)?)
            .bind(prior.updated_at_ms)
            .bind(user)
            .bind(&prior.id)
            .bind(expected)
            .persistent(false)
            .execute(&self.pool)
            .await?
            .rows_affected();
            Ok((n == 1).then_some(prior))
        }

        async fn review_content(
            &self,
            user: &str,
            source: &str,
        ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>
        {
            let raw: Option<String> = sqlx::query_scalar(
                "SELECT payload FROM \
                 review_content_manifests WHERE user_id=$1 AND source_id=$2",
            )
            .bind(user)
            .bind(source)
            .fetch_optional(&self.pool)
            .await?;
            Ok(raw.as_deref().map(serde_json::from_str).transpose()?)
        }
        async fn review_commit_content(
            &self,
            user: &str,
            commit: &crate::review_pipeline::content::ContentCommit,
        ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>
        {
            use crate::review_pipeline::content::Manifest;
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            let raw: Option<String> = sqlx::query_scalar(
                "SELECT payload FROM \
                 review_content_manifests WHERE user_id=$1 AND source_id=$2",
            )
            .bind(user)
            .bind(&commit.source_id)
            .fetch_optional(&mut *tx)
            .await?;
            let old: Option<Manifest> =
                raw.as_deref().map(serde_json::from_str).transpose()?;
            let next =
                commit.manifest(old.as_ref().map_or(1, |m| m.revision + 1));
            if old
                .as_ref()
                .is_some_and(|m| m.fingerprint == next.fingerprint)
            {
                return Ok(old);
            }
            if old.as_ref().map_or(0, |m| m.revision)
                != commit.expected_revision
            {
                return Ok(None);
            }
            let valid: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM \
                 review_analysis_jobs WHERE user_id=$1 AND id=ANY($2) AND \
                 replace(payload::jsonb->'line'->>'episodeId',':','_')=$3",
            )
            .bind(user)
            .bind(&next.analysis_ids)
            .bind(&next.episode_id)
            .fetch_one(&mut *tx)
            .await?;
            anyhow::ensure!(
                valid as usize == next.analysis_ids.len(),
                "Snapshot contains an unavailable or different episode cue"
            );
            sqlx::query(
                "INSERT INTO \
                 review_content_manifests(user_id,source_id,payload) \
                 VALUES($1,$2,$3) ON CONFLICT(user_id,source_id) DO UPDATE SET \
                 payload=EXCLUDED.payload",
            )
            .bind(user)
            .bind(&next.source_id)
            .bind(serde_json::to_string(&next)?)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE review_analysis_jobs j SET interested=true \
                WHERE j.user_id=$1 AND j.id=ANY($2) AND EXISTS(SELECT 1 FROM \
                review_analysis_jobs h WHERE h.user_id=j.user_id AND \
                h.interested AND \
                replace(h.payload::jsonb->'line'->>'episodeId',':',\
                '_')=replace(j.payload::jsonb->'line'->>'episodeId',':','_') \
                AND \
                h.payload::jsonb->'line'->>'lineStartMs'=j.payload::jsonb->'lin\
                e'->>'lineStartMs' AND \
                h.payload::jsonb->'line'->>'lineText'=j.payload::jsonb->'line'-\
                >>'lineText' AND \
                h.payload::jsonb->'line'->>'lang'=j.payload::jsonb->'line'->>'l\
                ang')",
            )
            .bind(user)
            .bind(&next.analysis_ids)
            .execute(&mut *tx)
            .await?;
            let episodes = vec![
                next.episode_id.clone(),
                old.as_ref().map_or_else(
                    || next.episode_id.clone(),
                    |m| m.episode_id.clone(),
                ),
            ];
            sqlx::query(
                "UPDATE review_analysis_jobs j SET status='superseded',\
                lease='',payload=jsonb_set((payload::jsonb-'analysis'),\
                '{error}','\"source_changed\"'::jsonb)::text WHERE user_id=$1 \
                AND replace(payload::jsonb->'line'->>'episodeId',':',\
                '_')=ANY($2) AND NOT EXISTS(SELECT 1 FROM \
                review_content_manifests m WHERE m.user_id=j.user_id AND \
                m.payload::jsonb->'analysisIds' ? j.id) AND ($4 OR NOT \
                j.interested OR j.id=ANY($3) OR EXISTS(SELECT 1 FROM \
                review_analysis_jobs n WHERE n.user_id=j.user_id AND \
                n.id=ANY($5) AND \
                replace(n.payload::jsonb->'line'->>'episodeId',':',\
                '_')=replace(j.payload::jsonb->'line'->>'episodeId',':','_') \
                AND \
                n.payload::jsonb->'line'->>'lineStartMs'=j.payload::jsonb->'lin\
                e'->>'lineStartMs' AND \
                n.payload::jsonb->'line'->>'lineText'=j.payload::jsonb->'line'-\
                >>'lineText' AND \
                n.payload::jsonb->'line'->>'lang'=j.payload::jsonb->'line'->>'l\
                ang'))",
            )
            .bind(user)
            .bind(&episodes)
            .bind(
                old.as_ref()
                    .map(|m| m.analysis_ids.clone())
                    .unwrap_or_default(),
            )
            .bind(next.deleted)
            .bind(&next.analysis_ids)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE review_analysis_jobs SET status='queued',\
                lease='',attempts=0,available_at=0,\
                payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
                id=ANY($2) AND status IN ('staged','superseded')",
            )
            .bind(user)
            .bind(&next.analysis_ids)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(Some(next))
        }
        async fn review_worker_heartbeat(
            &self,
            now: i64,
        ) -> anyhow::Result<()> {
            sqlx::query(
                "INSERT INTO review_worker_health(singleton,\
                seen_at_ms) VALUES(1,$1) ON CONFLICT(singleton) DO UPDATE SET \
                seen_at_ms=GREATEST(review_worker_health.seen_at_ms,\
                EXCLUDED.seen_at_ms)",
            )
            .bind(now)
            .execute(&self.pool)
            .await?;
            Ok(())
        }
        async fn review_worker_seen(&self) -> anyhow::Result<Option<i64>> {
            Ok(sqlx::query_scalar(
                "SELECT seen_at_ms FROM review_worker_health WHERE singleton=1",
            )
            .fetch_optional(&self.pool)
            .await?)
        }
        async fn review_imported(&self, user: &str) -> anyhow::Result<bool> {
            Ok(sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM review_baseline_imports WHERE \
                     user_id=$1)",
            )
            .bind(user)
            .fetch_one(&self.pool)
            .await?)
        }
        async fn review_reconcile(
            &self,
            job: &crate::review_pipeline::Job,
        ) -> anyhow::Result<()> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(&job.user)
            .execute(&mut *tx)
            .await?;
            reconcile_ready(&mut tx, job).await?;
            tx.commit().await?;
            Ok(())
        }
        async fn review_provider_run(
            &self,
            job: &crate::review_pipeline::Job,
            run: crate::review_pipeline::brainbase::Run,
        ) -> anyhow::Result<bool> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(&job.user)
            .execute(&mut *tx)
            .await?;
            let spent: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM \
                 review_analysis_jobs WHERE user_id=$1 AND \
                 (payload::jsonb->'providerRun'->>'startedAtMs')::bigint >= $2",
            )
            .bind(&job.user)
            .bind(run.started_at_ms - 3600000)
            .fetch_one(&mut *tx)
            .await?;
            let changed = sqlx::query(
                "UPDATE review_analysis_jobs SET \
                payload=jsonb_set(payload::jsonb,'{providerRun}',\
                $1::jsonb)::text WHERE user_id=$2 AND id=$3 AND lease=$4 AND \
                status='running' AND ($5 OR payload::jsonb->'providerRun' IS \
                DISTINCT FROM 'null'::jsonb AND payload::jsonb ? \
                'providerRun') AND ($6 OR \
                COALESCE(payload::jsonb->'providerRun',\
                'null'::jsonb)='null'::jsonb)",
            )
            .bind(serde_json::to_string(&run)?)
            .bind(&job.user)
            .bind(&job.id)
            .bind(&job.lease)
            .bind(spent < 10)
            .bind(run.thread_id.is_some())
            .execute(&mut *tx)
            .await?
            .rows_affected();
            tx.commit().await?;
            Ok(changed == 1)
        }
        async fn review_retry_failed(&self, user: &str) -> anyhow::Result<u64> {
            let sources = sqlx::query(
                "UPDATE review_reading_sources SET \
                 blocked=false,available_at=0 WHERE user_id=$1 AND blocked",
            )
            .bind(user)
            .execute(&self.pool)
            .await?
            .rows_affected();
            Ok(sources
                + sqlx::query(
                    "UPDATE review_analysis_jobs SET \
                status='queued',attempts=0,available_at=0,lease='',\
                payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
                status IN ('failed','deferred')",
                )
                .bind(user)
                .execute(&self.pool)
                .await?
                .rows_affected())
        }
        async fn review_retry(
            &self,
            user: &str,
            id: &str,
        ) -> anyhow::Result<bool> {
            Ok(sqlx::query(
                "UPDATE review_analysis_jobs SET status='queued',\
                attempts=0,available_at=0,lease='',\
                payload=(payload::jsonb-'error')::text WHERE user_id=$1 AND \
                id=$2 AND status IN ('failed','retry')",
            )
            .bind(user)
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected()
                == 1)
        }
        async fn review_ingest_reading(
            &self,
            now: i64,
        ) -> anyhow::Result<bool> {
            use crate::review_pipeline::ingestion;
            let mut tx = self.pool.begin().await?;
            let row = sqlx::query(
                "WITH next_source AS MATERIALIZED (
                    SELECT q.* FROM review_reading_sources q
                    JOIN settings s ON s.user_id=q.user_id
                      AND s.key='saviBackgroundReview'
                      AND s.value_type='bool' AND s.value='true'
                    WHERE q.available_at<=$1
                      AND q.next_sentence<q.total_sentences
                    ORDER BY q.available_at,q.user_id,q.document_id
                    FOR UPDATE OF q SKIP LOCKED LIMIT 1
                 )
                 SELECT q.user_id,q.document_id,q.next_sentence,
                    q.total_sentences AS total,doc.body->>'title' AS title,
                    doc.body->>'author' AS author,
                    (SELECT jsonb_agg(e.value ORDER BY e.n)::text
                     FROM jsonb_array_elements(doc.body->'sentences')
                     WITH ORDINALITY e(value,n)
                     WHERE e.n>GREATEST(0,q.next_sentence-3)
                       AND e.n<=q.next_sentence+25) AS sentences
                 FROM next_source q JOIN reading_documents d
                   ON d.user_id=q.user_id AND d.id=q.document_id
                 CROSS JOIN LATERAL (SELECT
                    public.review_reading_json(d.document) AS body OFFSET 0
                 ) doc",
            )
            .bind(now)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(row) = row else { return Ok(false) };
            let user: String = row.get("user_id");
            let id: String = row.get("document_id");
            let offset = row.get::<i32, _>("next_sentence") as usize;
            let total = row.get::<i32, _>("total") as usize;
            // Match normal enqueue's account lock and global queue cap.
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(&user)
            .execute(&mut *tx)
            .await?;
            let sentences: Vec<crate::reading::Sentence> =
                serde_json::from_str(row.get("sentences"))?;
            let jobs = ingestion::jobs(
                &user,
                &id,
                row.get("title"),
                row.get::<Option<&str>, _>("author").unwrap_or("Reading"),
                offset,
                &sentences,
            );
            let ids: Vec<_> = jobs.iter().map(|j| j.id.clone()).collect();
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM \
                 review_analysis_jobs WHERE user_id=$1 AND status IN \
                 ('queued','retry','running','staged')",
            )
            .bind(&user)
            .fetch_one(&mut *tx)
            .await?;
            let existing: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM \
                 review_analysis_jobs WHERE user_id=$1 AND id=ANY($2) AND \
                 status IN ('queued','retry','running','staged')",
            )
            .bind(&user)
            .bind(&ids)
            .fetch_one(&mut *tx)
            .await?;
            if count + jobs.len() as i64 - existing > 10000 {
                sqlx::query(
                    "UPDATE review_reading_sources SET \
                     blocked=true,available_at=$3 WHERE user_id=$1 AND \
                     document_id=$2",
                )
                .bind(&user)
                .bind(&id)
                .bind(now + 3600000)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
                return Ok(false);
            }
            for j in jobs {
                sqlx::query(
                    "INSERT INTO review_analysis_jobs(user_id,id,\
                    payload,interested,status) VALUES($1,$2,$3,false,'queued') \
                    ON CONFLICT DO NOTHING",
                )
                .bind(&user)
                .bind(&j.id)
                .bind(serde_json::to_string(&j)?)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query(
                "UPDATE review_reading_sources SET \
                 next_sentence=$3,available_at=0,blocked=false WHERE \
                 user_id=$1 AND document_id=$2",
            )
            .bind(&user)
            .bind(&id)
            .bind((offset + ingestion::BATCH).min(total) as i32)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(true)
        }
        async fn review_profile(
            &self,
            user: &str,
        ) -> anyhow::Result<serde_json::Value> {
            let total: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM review_vocabulary WHERE user_id=$1",
            )
            .bind(user)
            .fetch_one(&self.pool)
            .await?;
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT \
                json_build_object('id',id,'forms',forms[1:3],'source',\
                public.review_index_json(payload)->>'source','meaning',\
                left(public.review_index_json(payload)->>'meaning',256))::text \
                FROM \
                review_vocabulary WHERE user_id=$1 ORDER BY \
                (public.review_index_json(payload)->>'source' <> 'confirmed'),\
                id LIMIT 64",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?;
            let mut sample = Vec::with_capacity(rows.len());
            for raw in rows {
                let mut row: serde_json::Value = serde_json::from_str(&raw)?;
                // Each character can use two code points in the projection.
                if let Some(text) = row["meaning"].as_str() {
                    let decoded = crate::watch_shelf::display_label(text);
                    row["meaning"] =
                        decoded.chars().take(128).collect::<String>().into();
                }
                sample.push(row);
            }
            Ok(serde_json::json!({"recordCount":total,"sample":sample}))
        }
        async fn review_view_revision(
            &self,
            user: &str,
        ) -> anyhow::Result<String> {
            let revision: Option<i64> = sqlx::query_scalar(
                "SELECT revision FROM review_view_revision WHERE user_id=$1",
            )
            .bind(user)
            .fetch_optional(&self.pool)
            .await?;
            Ok(revision.unwrap_or(0).to_string())
        }
        async fn review_revision(&self, user: &str) -> anyhow::Result<i64> {
            Ok(sqlx::query_scalar(
                "SELECT revision FROM review_knowledge_revision WHERE \
                     user_id=$1",
            )
            .bind(user)
            .fetch_optional(&self.pool)
            .await?
            .unwrap_or(0))
        }
        async fn review_progress(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<serde_json::Value>> {
            let day = savi_core::event::now_ms().div_euclid(86_400_000);
            let account_limit = crate::review_pipeline::daily_limit(
                "SAVI_REVIEW_ACCOUNT_DAILY_ANALYSES",
                200,
            );
            let global_limit = crate::review_pipeline::daily_limit(
                "SAVI_REVIEW_GLOBAL_DAILY_ANALYSES",
                1000,
            );
            let rows = sqlx::query(
                "WITH budget AS (SELECT count(*) AS \
                 total,count(*) FILTER(WHERE user_id=$1) AS account FROM \
                 review_analysis_starts WHERE day=$2) SELECT episode_group AS \
                 episode,CASE WHEN (status='retry' AND \
                 reason_code='analysis_daily_budget') OR (status IN \
                 ('queued','retry') AND NOT has_analysis AND NOT \
                 has_provider_run AND (budget.account>=CASE WHEN interested \
                 THEN $3 ELSE LEAST($3,GREATEST(1,$3*3/4)) END OR \
                 budget.total>=CASE WHEN interested THEN $4 ELSE \
                 LEAST($4,GREATEST(1,$4*3/4)) END)) THEN 'budget_wait' ELSE \
                 status END AS status,count(*) AS count,min(available_at) AS \
                 next FROM review_analysis_jobs CROSS JOIN budget WHERE \
                 user_id=$1 GROUP BY 1,2 ORDER BY 1,2 LIMIT 200",
            )
            .bind(user)
            .bind(day)
            .bind(account_limit)
            .bind(global_limit)
            .fetch_all(&self.pool)
            .await?;
            let mut result: Vec<_> = rows
                .iter()
                .map(|r| {
                    serde_json::json!({
                        "episodeId":r.get::<String,
                        _>("episode"),
                        "status":r.get::<String,
                        _>("status"),
                        "count":r.get::<i64,
                        _>("count"),
                        "nextAttemptAtMs":r.get::<i64,
                        _>("next")
                    })
                })
                .collect();
            let sources = sqlx::query(
                "SELECT \
                 document_id,total_sentences-next_sentence AS \
                 remaining,blocked,available_at FROM review_reading_sources \
                 WHERE user_id=$1 AND next_sentence<total_sentences ORDER BY \
                 document_id LIMIT 100",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?;
            result.extend(sources.iter().map(|r| {
                serde_json::json!({"episodeId":format!("reading:{}",
                r.get::<String,_>("document_id")),"status":if r.get::<bool,
                _>("blocked") {"source_blocked"}else{"source_pending"},
                "count":r.get::<i32,_>("remaining"),
                "nextAttemptAtMs":r.get::<i64,_>("available_at")})
            }));
            Ok(result)
        }
        async fn review_recent(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<serde_json::Value>> {
            // Select metadata in SQL: never transfer sentence/context/analysis
            // payloads for a status poll.
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT \
                json_build_object('id',id,'episodeId',episode_group,'status',\
                status,'reasonCode',reason_code,'interested',interested)::text \
                FROM review_analysis_jobs WHERE user_id=$1 ORDER BY interested \
                DESC,available_at DESC,id LIMIT 100",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?;
            rows.iter().map(|r| Ok(serde_json::from_str(r)?)).collect()
        }
        async fn review_cue_job(
            &self,
            user: &str,
            cue: &crate::review_pipeline::Job,
        ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
            // Exact cue equality also guards hash collisions. The account/cue
            // expression index keeps this lookup independent of episode size.
            cue_job(&mut *self.pool.acquire().await?, user, cue).await
        }
        async fn review_reserve_analysis(
            &self,
            job: &crate::review_pipeline::Job,
            now: i64,
            account_limit: i64,
            global_limit: i64,
        ) -> anyhow::Result<bool> {
            let cap = |n: i64| {
                if job.interested {
                    n
                } else {
                    (n * 3 / 4).max(1).min(n)
                }
            };
            let (account_limit, global_limit) =
                (cap(account_limit), cap(global_limit));
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT \
                pg_advisory_xact_lock(hashtextextended('review-analysis-budget'\
                ,44))",
            )
            .execute(&mut *tx)
            .await?;
            let live: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM \
                 review_analysis_jobs WHERE user_id=$1 AND id=$2 AND lease=$3 \
                 AND status='running' AND available_at>$4)",
            )
            .bind(&job.user)
            .bind(&job.id)
            .bind(&job.lease)
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
            if !live {
                return Ok(false);
            }
            let duplicate: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM \
                 review_analysis_starts WHERE user_id=$1 AND lease=$2)",
            )
            .bind(&job.user)
            .bind(&job.lease)
            .fetch_one(&mut *tx)
            .await?;
            if duplicate {
                return Ok(true);
            }
            let day = now.div_euclid(86400000);
            let row = sqlx::query(
                "SELECT count(*) AS total,count(*) \
                 FILTER(WHERE user_id=$1) AS account FROM \
                 review_analysis_starts WHERE day=$2",
            )
            .bind(&job.user)
            .bind(day)
            .fetch_one(&mut *tx)
            .await?;
            if row.get::<i64, _>("account") >= account_limit
                || row.get::<i64, _>("total") >= global_limit
            {
                return Ok(false);
            }
            sqlx::query(
                "INSERT INTO review_analysis_starts(user_id,lease,day) \
                 VALUES($1,$2,$3)",
            )
            .bind(&job.user)
            .bind(&job.lease)
            .bind(day)
            .execute(&mut *tx)
            .await?;
            sqlx::query("DELETE FROM review_analysis_starts WHERE day<$1")
                .bind(day - 30)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(true)
        }
        async fn review_enqueue(
            &self,
            mut job: crate::review_pipeline::Job,
        ) -> anyhow::Result<String> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(&job.user)
            .execute(&mut *tx)
            .await?;
            if job.interested && job.status != "staged" {
                if let Some(current) =
                    cue_job(&mut *tx, &job.user, &job).await?
                {
                    job = current;
                    job.interested = true;
                } else {
                    let managed: bool = sqlx::query_scalar(
                        "SELECT EXISTS(SELECT \
                         1 FROM review_content_manifests WHERE user_id=$1 AND \
                         payload::jsonb->>'episodeId'=$2 AND \
                         payload::jsonb->>'deleted'='true')",
                    )
                    .bind(&job.user)
                    .bind(job.line.episode_id.replace(':', "_"))
                    .fetch_one(&mut *tx)
                    .await?;
                    if managed {
                        job.status = "superseded".into();
                        job.error = Some("source_changed".into());
                    }
                }
            }
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM review_analysis_jobs WHERE \
                     user_id=$1 AND id=$2)",
            )
            .bind(&job.user)
            .bind(&job.id)
            .fetch_one(&mut *tx)
            .await?;
            if !exists {
                // An abandoned partial upload must not permanently fill the
                // queue. Only uncommitted, uninterested staging expires.
                // Clients replay complete batches if a very old interrupted
                // upload is resumed.
                sqlx::query(
                    "DELETE FROM review_analysis_jobs WHERE \
                     (user_id,id) IN (SELECT j.user_id,j.id FROM \
                     review_analysis_jobs j WHERE j.user_id=$1 AND \
                     j.status='staged' AND NOT j.interested AND \
                     j.created_at<$2 AND NOT EXISTS(SELECT 1 FROM \
                     review_content_manifests m WHERE m.user_id=j.user_id AND \
                     m.payload::jsonb->'analysisIds' ? j.id) ORDER BY \
                     j.created_at LIMIT 1000 FOR UPDATE SKIP LOCKED)",
                )
                .bind(&job.user)
                .bind(savi_core::event::now_ms() - 86_400_000)
                .execute(&mut *tx)
                .await?;
                let count: i64 = sqlx::query_scalar(
                    "SELECT count(*) FROM review_analysis_jobs WHERE \
                         user_id=$1 AND status IN \
                         ('queued','retry','running','staged')",
                )
                .bind(&job.user)
                .fetch_one(&mut *tx)
                .await?;
                anyhow::ensure!(
                    count < if job.interested { 10500 } else { 10000 },
                    "Analysis queue limit reached"
                );
                // Completed, unreferenced cache entries are expendable. Managed
                // source manifests remain intact; active work has its own cap.
                sqlx::query(
                    "DELETE FROM review_analysis_jobs WHERE (user_id,\
                    id) IN (SELECT user_id,id FROM review_analysis_jobs WHERE \
                    user_id=$1 AND status IN ('ready','complete') AND \
                    COALESCE(payload::jsonb->'providerRun',\
                    'null'::jsonb)='null'::jsonb AND NOT EXISTS(SELECT 1 FROM \
                    review_content_manifests m WHERE \
                    m.user_id=review_analysis_jobs.user_id AND \
                    m.payload::jsonb->'analysisIds' ? review_analysis_jobs.id) \
                    AND (SELECT count(*) FROM review_analysis_jobs WHERE \
                    user_id=$1)>=10000 ORDER BY available_at,id FOR UPDATE \
                    SKIP LOCKED LIMIT 1)",
                )
                .bind(&job.user)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query(
                "INSERT INTO review_analysis_jobs(user_id,id,payload,\
                interested,status) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,\
                id) DO UPDATE SET interested=review_analysis_jobs.interested \
                OR EXCLUDED.interested,status=CASE WHEN \
                review_analysis_jobs.status='paused' OR (EXCLUDED.interested \
                AND (review_analysis_jobs.status='staged' OR \
                (review_analysis_jobs.status='retry' AND \
                review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
                udget'))) THEN 'queued' ELSE review_analysis_jobs.status END,\
                attempts=CASE WHEN review_analysis_jobs.status='paused' OR \
                (EXCLUDED.interested AND (review_analysis_jobs.status='staged' \
                OR (review_analysis_jobs.status='retry' AND \
                review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
                udget'))) THEN 0 ELSE review_analysis_jobs.attempts END,\
                available_at=CASE WHEN review_analysis_jobs.status='paused' OR \
                (EXCLUDED.interested AND (review_analysis_jobs.status='staged' \
                OR (review_analysis_jobs.status='retry' AND \
                review_analysis_jobs.payload::jsonb->>'error'='analysis_daily_b\
                udget'))) THEN 0 ELSE review_analysis_jobs.available_at END",
            )
            .bind(&job.user)
            .bind(&job.id)
            .bind(serde_json::to_string(&job)?)
            .bind(job.interested)
            .bind(&job.status)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(job.id)
        }
        async fn review_job(
            &self,
            user: &str,
            id: &str,
        ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
            sqlx::query(
                "SELECT * FROM review_analysis_jobs WHERE user_id=$1 AND id=$2",
            )
            .bind(user)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(review_job_row)
            .transpose()
        }
        async fn review_claim(
            &self,
            now: i64,
            lease_ms: i64,
            interested_only: bool,
        ) -> anyhow::Result<Option<crate::review_pipeline::Job>> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT \
                    pg_advisory_xact_lock(hashtextextended('review-worker-capac\
                    ity',43))",
            )
            .execute(&mut *tx)
            .await?;
            let running: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM \
                 review_analysis_jobs WHERE status='running' AND \
                 available_at>$1",
            )
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
            if running >= if interested_only { 4 } else { 3 } {
                return Ok(None);
            }
            sqlx::query(
                "UPDATE review_analysis_jobs SET status='failed' WHERE \
                 status='running' AND attempts>=5 AND available_at<=$1",
            )
            .bind(now)
            .execute(&mut *tx)
            .await?;
            let account_limit = crate::review_pipeline::daily_limit(
                "SAVI_REVIEW_ACCOUNT_DAILY_ANALYSES",
                200,
            );
            let global_limit = crate::review_pipeline::daily_limit(
                "SAVI_REVIEW_GLOBAL_DAILY_ANALYSES",
                1000,
            );
            // Do not claim and rewrite thousands of jobs once the daily budget
            // is spent. Cached analyses/provider receipts can still complete.
            let row = sqlx::query(
                "WITH budget AS MATERIALIZED (SELECT user_id,\
                count(*) AS n FROM review_analysis_starts WHERE day=$5 GROUP \
                BY user_id), candidate AS (SELECT j.user_id,j.id FROM \
                review_analysis_jobs j WHERE available_at<=$1 AND (NOT $4 OR \
                interested) AND (attempts<5 OR status='paused' OR \
                (status='ready' AND has_analysis)) AND (status IN (\
                'queued','retry',\
                'running') OR (status='ready' AND interested) OR \
                (status='paused' AND EXISTS (SELECT 1 FROM settings s \
                WHERE s.user_id=j.user_id AND key='saviBackgroundReview' \
                AND value_type='bool' AND value='true') \
                AND (NOT interested OR EXISTS (SELECT 1 FROM settings s \
                WHERE s.user_id=j.user_id AND key='saviSavePausedHovers' \
                AND value_type='bool' AND value='true')) \
                AND (j.payload::jsonb->'requiresTranscriptSync'='false'::jsonb \
                OR EXISTS (SELECT 1 FROM settings s WHERE s.user_id=j.user_id \
                AND key='transcriptSync.enabled' AND value_type='bool' \
                AND value='true')))) AND \
                (has_analysis OR has_provider_run OR (COALESCE((SELECT n FROM \
                budget b WHERE b.user_id=j.user_id),0)<CASE WHEN interested \
                THEN $6 ELSE LEAST($6,GREATEST(1,$6*3/4)) END AND \
                COALESCE((SELECT sum(n) FROM budget),0)<CASE WHEN interested \
                THEN $7 ELSE LEAST($7,GREATEST(1,$7*3/4)) END)) ORDER BY \
                interested DESC,available_at,j.user_id,j.id FOR UPDATE OF j \
                SKIP LOCKED LIMIT 1) UPDATE review_analysis_jobs j SET \
                status='running',attempts=CASE WHEN j.status='paused' OR \
                j.status='ready' THEN 1 ELSE j.attempts+1 END,lease=$2,\
                available_at=$3 FROM candidate c WHERE j.user_id=c.user_id AND \
                j.id=c.id RETURNING j.*",
            )
            .bind(now)
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(now + lease_ms)
            .bind(interested_only)
            .bind(now.div_euclid(86400000))
            .bind(account_limit)
            .bind(global_limit)
            .fetch_optional(&mut *tx)
            .await?;
            tx.commit().await?;
            row.as_ref().map(review_job_row).transpose()
        }
        async fn review_finish(
            &self,
            job: &crate::review_pipeline::Job,
            analysis: Option<crate::review_pipeline::Analysis>,
            error: Option<String>,
            now: i64,
        ) -> anyhow::Result<bool> {
            let mut payload = job.clone();
            let disabled = error.as_deref() == Some("disabled");
            payload.analysis = if disabled {
                job.analysis.clone()
            } else {
                analysis
            };
            payload.error = error;
            let pending = payload.error.as_deref() == Some("provider_pending");
            let daily_wait =
                payload.error.as_deref() == Some("analysis_daily_budget");
            let budget_wait = daily_wait
                || payload.error.as_deref()
                    == Some("provider_budget_or_stale_lease");
            if pending || budget_wait || payload.analysis.is_some() || disabled
            {
                payload.attempts = 0;
            }
            let status = if payload
                .error
                .as_deref()
                .is_some_and(crate::review_pipeline::brainbase::permanent)
            {
                "failed"
            } else if payload.error.as_deref() == Some("disabled") {
                "paused"
            } else if payload.error.as_deref() == Some("needs_context") {
                "deferred"
            } else if payload.analysis.is_some() {
                "ready"
            } else if payload.attempts >= 5 {
                "failed"
            } else {
                "retry"
            };
            let available = if daily_wait {
                (now.div_euclid(86400000) + 1) * 86400000
            } else if budget_wait {
                now + 60_000
            } else if pending {
                now + 10_000
            } else if payload.analysis.is_some() || disabled {
                now
            } else {
                now + 30_000 * (1_i64 << job.attempts.min(5))
            };
            let mut tx = self.pool.begin().await?;
            if status == "ready" {
                // Match publication lock order before locking the job.
                sqlx::query(
                    "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
                )
                .bind(&job.user)
                .execute(&mut *tx)
                .await?;
            }
            let updated = sqlx::query(
                "UPDATE review_analysis_jobs SET \
                payload=jsonb_set($1::jsonb,'{providerRun}',\
                    COALESCE(payload::jsonb->'providerRun',\
                        'null'::jsonb))::text,status=$2,available_at=CASE \
                            WHEN $8 AND interested AND NOT $9 THEN $10 ELSE \
                                $3 END,attempts=$7 WHERE user_id=$4 AND id=$5 \
                                    AND lease=$6 AND status='running' \
                                    AND available_at>$10",
            )
            .bind(serde_json::to_string(&payload)?)
            .bind(status)
            .bind(available)
            .bind(&job.user)
            .bind(&job.id)
            .bind(&job.lease)
            .bind(payload.attempts)
            .bind(daily_wait)
            .bind(job.interested)
            .bind(now)
            .execute(&mut *tx)
            .await?
            .rows_affected()
                == 1;
            if updated && status == "ready" {
                reconcile_ready(&mut tx, job).await?;
            }
            tx.commit().await?;
            Ok(updated)
        }
        async fn review_all_knowledge(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
            let forms: &[String] = &[];
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
            )
            .execute(&mut *tx)
            .await?;
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND \
                 (cardinality($2::text[])=0 OR forms && $2)",
            )
            .bind(user)
            .bind(forms)
            .fetch_all(&mut *tx)
            .await?;
            let mut records: Vec<crate::review_pipeline::Knowledge> = rows
                .iter()
                .map(|r| serde_json::from_str(r))
                .collect::<Result<_, _>>()?;
            records.extend(word_knowledge(&mut tx, user, forms).await?);
            tx.commit().await?;
            Ok(records)
        }
        async fn review_knowledge(
            &self,
            user: &str,
            forms: &[String],
        ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>> {
            if forms.is_empty() {
                return Ok(vec![]);
            }
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
            )
            .execute(&mut *tx)
            .await?;
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND \
                 (cardinality($2::text[])=0 OR forms && $2)",
            )
            .bind(user)
            .bind(forms)
            .fetch_all(&mut *tx)
            .await?;
            let mut records: Vec<crate::review_pipeline::Knowledge> = rows
                .iter()
                .map(|r| serde_json::from_str(r))
                .collect::<Result<_, _>>()?;
            records.extend(word_knowledge(&mut tx, user, forms).await?);
            tx.commit().await?;
            Ok(records)
        }
        async fn review_import(
            &self,
            user: &str,
            records: Vec<crate::review_pipeline::Knowledge>,
        ) -> anyhow::Result<bool> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            let added = sqlx::query(
                "INSERT INTO \
                 review_baseline_imports(user_id,imported_at) VALUES($1,$2) ON \
                 CONFLICT DO NOTHING",
            )
            .bind(user)
            .bind(savi_core::event::now_ms())
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if added == 0 {
                return Ok(false);
            }
            sqlx::query(
                "INSERT INTO settings(user_id,key,value,value_type,\
                version,updated_at_ms) VALUES($1,'saviVocabularyBootstrapped',\
                'true','bool',1,$2) ON CONFLICT(user_id,key) DO UPDATE SET \
                value='true',value_type='bool',version=settings.version+1,\
                updated_at_ms=EXCLUDED.updated_at_ms",
            )
            .bind(user)
            .bind(savi_core::event::now_ms())
            .execute(&mut *tx)
            .await?;
            // One bounded import request, one database round trip for all
            // records.
            sqlx::query(
                "INSERT INTO \
                 review_vocabulary(user_id,id,forms,payload) SELECT \
                 $1,record->>'id',ARRAY(SELECT \
                 jsonb_array_elements_text(record->'forms')),record::text FROM \
                 jsonb_array_elements($2::jsonb) AS record ON CONFLICT DO \
                 NOTHING",
            )
            .bind(user)
            .bind(serde_json::to_string(&records)?)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "INSERT INTO \
                 review_knowledge_revision(user_id,revision) VALUES($1,1) ON \
                 CONFLICT(user_id) DO UPDATE SET \
                 revision=review_knowledge_revision.revision+1",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            // Fence in-flight workers as well as previously prepared
            // interpretations.
            sqlx::query(
                "UPDATE review_analysis_jobs SET \
                payload=(payload::jsonb - 'analysis' - 'providerRun')::text,\
                    status='queued',lease='',attempts=0,available_at=0 WHERE \
                        user_id=$1 AND status NOT IN ('staged',\
                            'superseded')",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(true)
        }
        async fn review_publish(
            &self,
            user: &str,
            id: &str,
            now: i64,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            let enabled: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM settings \
                 WHERE user_id=$1 AND key IN \
                 ('saviBackgroundReview','saviSavePausedHovers') AND \
                 value_type='bool' AND value='true'",
            )
            .bind(user)
            .fetch_one(&mut *tx)
            .await?;
            if enabled != 2 {
                return Ok(vec![]);
            }
            let Some(row) = sqlx::query(
                "SELECT * FROM review_analysis_jobs WHERE user_id=$1 AND id=$2 \
                     FOR UPDATE",
            )
            .bind(user)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            else {
                return Ok(vec![]);
            };
            let j = review_job_row(&row)?;
            if !j.interested
                || matches!(
                    j.status.as_str(),
                    "staged" | "superseded" | "paused"
                )
            {
                return Ok(vec![]);
            }
            let Some(a) = &j.analysis else {
                return Ok(vec![]);
            };
            let forms: Vec<String> = a
                .targets
                .iter()
                .flat_map(|t| t.point.forms.clone())
                .collect();
            let rows: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM review_vocabulary WHERE user_id=$1 AND forms \
                 && $2",
        )
        .bind(user)
        .bind(&forms)
        .fetch_all(&mut *tx)
        .await?;
            let mut known: Vec<crate::review_pipeline::Knowledge> = rows
                .iter()
                .map(|r| serde_json::from_str(r))
                .collect::<Result<_, _>>()?;
            if !forms.is_empty() {
                known.extend(word_knowledge(&mut tx, user, &forms).await?);
            }
            let setting_rows = sqlx::query(
                "SELECT key,value::text FROM settings \
                 WHERE user_id=$1 AND key IN \
                 ('saviAutoAdmit','saviDailyAdmissions')",
            )
            .bind(user)
            .fetch_all(&mut *tx)
            .await?;
            let auto = setting_rows.iter().any(|r| {
                r.get::<&str, _>("key") == "saviAutoAdmit"
                    && r.get::<&str, _>("value") == "true"
            });
            let limit = setting_rows
                .iter()
                .find(|r| r.get::<&str, _>("key") == "saviDailyAdmissions")
                .and_then(|r| r.get::<&str, _>("value").parse::<usize>().ok())
                .unwrap_or(3)
                .min(20);
            let point_ids: Vec<_> = a
                .targets
                .iter()
                .map(|t| crate::watch_shelf::db_label(&t.point.id))
                .collect();
            let focuses: Vec<_> = a
                .targets
                .iter()
                .map(|t| crate::watch_shelf::db_label(&t.point.term))
                .collect();
            let day = now.div_euclid(86400000) * 86400000;
            let raw: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review WHERE \
                     user_id=$1 AND \
                     (public.review_index_json(payload)->'learningPoint'\
                     ->>'id'=ANY($2) OR \
                     public.review_index_json(payload)->>'focus'=ANY($3) \
                     OR id IN (SELECT item_id \
                     FROM watch_review_actions WHERE user_id=$1 AND \
                     payload::jsonb->>'action'='admit' AND \
                     (payload::jsonb->>'atMs')::bigint >=$4 AND \
                     (payload::jsonb->>'atMs')::bigint <$4+86400000))",
            )
            .bind(user)
            .bind(&point_ids)
            .bind(&focuses)
            .bind(day)
            .fetch_all(&mut *tx)
            .await?;
            let mut all: Vec<crate::watch_review::WatchItem> = raw
                .iter()
                .map(|v| serde_json::from_str(v))
                .collect::<Result<_, _>>()?;
            let item_ids: Vec<_> = all.iter().map(|i| i.id.clone()).collect();
            let raw: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review_actions WHERE user_id=$1 AND \
                     item_id=ANY($2) ORDER BY seq",
            )
            .bind(user).bind(&item_ids)
            .fetch_all(&mut *tx)
            .await?;
            let mut actions: Vec<crate::watch_review::WatchAction> = raw
                .iter()
                .map(|v| serde_json::from_str(v))
                .collect::<Result<_, _>>()?;
            crate::watch_review::fold_actions(&mut all, &actions);

            let mut ids = vec![];
            let mut waiting = false;
            for t in &a.targets {
                if crate::review_pipeline::covered_target(t, &known)
                    || (t.familiarity
                        == crate::review_pipeline::Familiarity::LikelyFamiliar
                        && !crate::review_pipeline::is_learning(
                            &t.point, &known,
                        ))
                {
                    continue;
                }
                let mut item = all
                    .iter()
                    .filter(|item| {
                        item.learning_kind == "vocabulary"
                            && item
                                .learning_point
                                .as_ref()
                                .is_some_and(|p| p.id == t.point.id)
                    })
                    .min_by_key(|item| item.created_at_ms)
                    .cloned()
                    .unwrap_or_else(|| {
                        crate::review_pipeline::item_for(&j, t, now)
                    });
                if source_retired(&mut tx, user, &item).await? {
                    crate::review_pipeline::content::refresh_source(
                        &mut item, &j,
                    );
                    // Merge into the stored text, preserving unknown fields,
                    // escaped NULs and the original pre-grading schedule.
                    let raw: Option<String> = sqlx::query_scalar(
                        "SELECT payload FROM watch_review WHERE \
                         user_id=$1 AND id=$2 FOR UPDATE",
                    )
                    .bind(user)
                    .bind(&item.id)
                    .fetch_optional(&mut *tx)
                    .await?;
                    if let Some(raw) = raw {
                        use crate::review_pipeline::content::source_patch;
                        let mut stored: serde_json::Value =
                            serde_json::from_str(&raw)?;
                        let patch = source_patch(&j);
                        let fields =
                            stored.as_object_mut().ok_or_else(|| {
                                anyhow::anyhow!("invalid stored review item")
                            })?;
                        for (key, value) in patch.as_object().unwrap() {
                            fields.insert(key.clone(), value.clone());
                        }
                        sqlx::query(
                            "UPDATE watch_review SET payload=$3,shelf=NULL \
                             WHERE user_id=$1 AND id=$2",
                        )
                        .bind(user)
                        .bind(&item.id)
                        .bind(stored.to_string())
                        .execute(&mut *tx)
                        .await?;
                    }
                }
                sqlx::query(
                    "INSERT INTO \
                     watch_review(user_id,id,payload,due_at_ms,dismissed) \
                     VALUES($1,$2,$3,$4,false) ON CONFLICT DO NOTHING",
                )
                .bind(user)
                .bind(&item.id)
                .bind(serde_json::to_string(&item)?)
                .bind(now)
                .execute(&mut *tx)
                .await?;
                let index = if let Some(index) =
                    all.iter().position(|i| i.id == item.id)
                {
                    index
                } else {
                    all.push(item.clone());
                    all.len() - 1
                };
                if auto
                    && t.familiarity
                        == crate::review_pipeline::Familiarity::LikelyUnfamiliar
                {
                    if let Some(action) = crate::review_pipeline::admission(
                        &all[index],
                        &all,
                        &actions,
                        limit,
                        now,
                    ) {
                        crate::watch_review::apply_action(
                            &mut all[index],
                            &action,
                        )
                        .map_err(anyhow::Error::msg)?;
                        sqlx::query(
                            "INSERT INTO \
                             watch_review_actions(user_id,id,item_id,payload) \
                             VALUES($1,$2,$3,$4)",
                        )
                        .bind(user)
                        .bind(action.id.to_string())
                        .bind(&action.item_id)
                        .bind(serde_json::to_string(&action)?)
                        .execute(&mut *tx)
                        .await?;
                        actions.push(action);
                    }
                }
                waiting |= auto
                    && t.familiarity
                        == crate::review_pipeline::Familiarity::LikelyUnfamiliar
                    && all[index].state == "candidate"
                    && !all[index].dismissed
                    && all[index].feedback.is_none();
                ids.push(item.id);
            }
            sqlx::query(
                "UPDATE review_analysis_jobs SET \
                 status=$3,available_at=$4,attempts=0 WHERE user_id=$1 AND \
                 id=$2",
            )
            .bind(user)
            .bind(id)
            .bind(if waiting { "ready" } else { "complete" })
            .bind(if waiting {
                (now.div_euclid(86400000) + 1) * 86400000
            } else {
                now
            })
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(all.into_iter().filter(|i| ids.contains(&i.id)).collect())
        }
        async fn watch_context_get(
            &self,
            user: &str,
            key: &str,
        ) -> anyhow::Result<Option<String>> {
            let started = std::time::Instant::now();
            let value: Option<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review_context WHERE user_id=$1 AND \
                     key=$2",
            )
            .bind(user)
            .bind(key)
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?;
            crate::savi_info!(
                "db_read family=watch_context rows={} \
                 payload_bytes={} elapsed_ms={}",
                usize::from(value.is_some()),
                value.as_ref().map_or(0, |v| v.len()),
                started.elapsed().as_millis()
            );
            Ok(value)
        }
        async fn watch_context_put(
            &self,
            user: &str,
            key: &str,
            payload: &str,
        ) -> anyhow::Result<()> {
            sqlx::query(
                "INSERT INTO \
                 watch_review_context(user_id,key,payload,updated_at_ms) \
                 VALUES($1,$2,$3,$4) ON CONFLICT(user_id,key) DO UPDATE SET \
                 payload=EXCLUDED.payload,updated_at_ms=EXCLUDED.updated_at_ms",
            )
            .bind(user)
            .bind(key)
            .bind(payload)
            .bind(savi_core::event::now_ms())
            .execute(&self.pool)
            .await?;
            Ok(())
        }
        async fn watch_context_existing_keys(
            &self,
            user: &str,
            keys: &[String],
        ) -> anyhow::Result<HashSet<String>> {
            let keys: Vec<String> = sqlx::query_scalar(
                "SELECT key FROM watch_review_context \
                 WHERE user_id=$1 AND key=ANY($2)",
            )
            .bind(user)
            .bind(keys)
            .fetch_all(&self.pool)
            .await?;
            Ok(keys.into_iter().collect())
        }
        async fn watch_context_recent(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<String>> {
            Ok(sqlx::query_scalar(
                "SELECT payload FROM watch_review_context \
                 WHERE user_id=$1 AND key LIKE 'decision:%' ORDER BY \
                 updated_at_ms DESC LIMIT 100",
            )
            .bind(user)
            .fetch_all(&self.pool)
            .await?)
        }
        async fn watch_review_browse(
            &self,
            user: &str,
            query: &crate::watch_shelf::BrowseQuery,
            now: i64,
        ) -> anyhow::Result<crate::watch_shelf::Page> {
            shelf::browse(self, user, query, now).await
        }
        async fn saved_review_items(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            let mut items = self.review_rows(user).await?;
            let retired =
                retired_ids(&mut *self.pool.acquire().await?, user, None)
                    .await?;
            items.retain(|item| {
                !retired.contains(&item.id)
                    && crate::watch_review::is_saved(item)
            });
            Ok(items)
        }
        async fn watch_review_list(
            &self,
            user: &str,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            let mut items = self.review_rows(user).await?;
            let forms = items
                .iter()
                .filter_map(|i| i.learning_point.as_ref())
                .flat_map(|p| p.forms.clone())
                .collect::<Vec<_>>();
            let known = self.review_knowledge(user, &forms).await?;
            let retired =
                retired_ids(&mut *self.pool.acquire().await?, user, None)
                    .await?;
            items.retain(|item| !retired.contains(&item.id));
            crate::review_pipeline::filter_known(&mut items, &known);
            Ok(items)
        }
        async fn watch_review_scoped(
            &self,
            user: &str,
            scope: crate::watch_review::ReviewScope<'_>,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            let (id, fields) = scope.prefilter();
            let rows = sqlx::query(include_str!("watch_review_scoped.sql"))
                .bind(user)
                .bind(id)
                .bind(r"\u0000")
                .bind(fields)
                .persistent(false)
                .fetch_all(&self.pool)
                .await?;
            let mut items = Vec::new();
            for row in rows {
                let mut item: crate::watch_review::WatchItem =
                    serde_json::from_str(row.get("payload"))?;
                if !scope.matches(&item) {
                    continue;
                }
                item.due_at_ms = row.get("due_at_ms");
                item.dismissed = row.get("dismissed");
                let raw: Vec<String> = row.get("actions");
                let actions = raw
                    .iter()
                    .map(|r| serde_json::from_str(r))
                    .collect::<Result<Vec<_>, _>>()?;
                crate::watch_review::fold_actions(
                    std::slice::from_mut(&mut item),
                    &actions,
                );
                items.push(item);
            }
            if items.is_empty() {
                return Ok(items);
            }
            let forms: Vec<_> = items
                .iter()
                .filter_map(|i| i.learning_point.as_ref())
                .flat_map(|p| p.forms.clone())
                .collect();
            let known = if forms.is_empty() {
                Vec::new()
            } else {
                self.review_knowledge(user, &forms).await?
            };
            let ids: Vec<_> = items.iter().map(|i| i.id.clone()).collect();
            let retired =
                retired_ids(&mut *self.pool.acquire().await?, user, Some(&ids))
                    .await?;
            items.retain(|item| !retired.contains(&item.id));
            crate::review_pipeline::filter_known(&mut items, &known);
            items.sort_by(|a, b| {
                a.due_at_ms.cmp(&b.due_at_ms).then_with(|| a.id.cmp(&b.id))
            });
            Ok(items)
        }
        async fn watch_review_is_bookmark(
            &self,
            user: &str,
            id: &str,
        ) -> anyhow::Result<bool> {
            let exists = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM watch_review WHERE user_id=$1 \
                 AND id=$2 AND payload::jsonb->>'kind'='bookmark')",
            )
            .bind(user)
            .bind(id)
            .persistent(false)
            .fetch_one(&self.pool)
            .await?;
            Ok(exists)
        }
        async fn watch_review_untimed_candidates(
            &self,
            user: &str,
            lang: &str,
            episode: &str,
        ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
            // NUL can round-trip in the original JSON text but not in jsonb.
            // Leave those rows for Rust's exact identity check.
            let identity = (!lang.contains('\0') && !episode.contains('\0'))
                .then(|| {
                    serde_json::json!({
                        "textTiming": "untimed",
                        "lang": lang,
                        "episodeId": episode,
                    })
                    .to_string()
                });
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review WHERE user_id=$1 AND \
                 CASE WHEN strpos(payload, $2) > 0 THEN TRUE \
                 ELSE payload::jsonb @> $3::text::jsonb END",
            )
            .bind(user)
            .bind(r"\u0000")
            .bind(identity)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            rows.iter()
                .map(|row| Ok(serde_json::from_str(row)?))
                .collect()
        }
        async fn watch_review_save(
            &self,
            user: &str,
            item: crate::watch_review::WatchItem,
        ) -> anyhow::Result<crate::watch_review::WatchItem> {
            sqlx::query(
                "INSERT INTO \
                 watch_review(user_id,id,payload,due_at_ms,dismissed,shelf) \
                 VALUES($1,$2,$3,$4,false,$5::text::jsonb) \
                 ON CONFLICT(user_id,id) DO NOTHING",
            )
            .bind(user)
            .bind(&item.id)
            .bind(serde_json::to_string(&item)?)
            .bind(item.due_at_ms)
            .bind(crate::watch_shelf::projection(&item).to_string())
            .execute(&self.pool)
            .await?;
            // Conflicts retain the original payload. Replay only this
            // item's actions, in the same order as watch_review_list.
            let row = sqlx::query(
                "SELECT payload,due_at_ms,dismissed FROM \
                 watch_review WHERE user_id=$1 AND id=$2",
            )
            .bind(user)
            .bind(&item.id)
            .fetch_one(&self.pool)
            .await?;
            let mut saved: crate::watch_review::WatchItem =
                serde_json::from_str(row.get::<&str, _>("payload"))?;
            saved.due_at_ms = row.get("due_at_ms");
            saved.dismissed = row.get("dismissed");
            let raw: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review_actions \
                 WHERE user_id=$1 AND item_id=$2 ORDER BY seq",
            )
            .bind(user)
            .bind(&item.id)
            .fetch_all(&self.pool)
            .await?;
            let actions = raw
                .iter()
                .map(|r| serde_json::from_str(r))
                .collect::<Result<Vec<_>, _>>()?;
            crate::watch_review::fold_actions(
                std::slice::from_mut(&mut saved),
                &actions,
            );
            Ok(saved)
        }
        async fn watch_review_action(
            &self,
            user: &str,
            action: crate::watch_review::WatchAction,
            daily_limit: usize,
        ) -> anyhow::Result<Option<crate::watch_review::WatchItem>> {
            let mut tx = self.pool.begin().await?;
            // Serialize admission and grading across cloud instances, not just
            // processes.
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 42))",
            )
            .bind(user)
            .execute(&mut *tx)
            .await?;
            // Grading needs one item. Admission additionally needs matching
            // focus and today's admission receipts, not the account's entire
            // history.
            let admission = matches!(
                action.action.as_str(),
                "admit"
                    | "episode_good"
                    | "episode_again"
                    | "episode_hard"
                    | "episode_easy"
            );
            let day = action.at_ms.div_euclid(86_400_000) * 86_400_000;
            let rows = sqlx::query(
                "SELECT payload,due_at_ms,dismissed FROM watch_review w WHERE \
                    user_id=$1 AND (id=$2 OR ($3 AND \
                    (lower(regexp_replace(\
                    public.review_index_json(payload)->>'focus',\
                    '[[:space:]]','','g'))=(SELECT \
                    lower(regexp_replace(\
                    public.review_index_json(payload)->>'focus',\
                    '[[:space:]]','','g')) FROM watch_review WHERE user_id=$1 \
                    AND id=$2) OR id IN (SELECT item_id FROM \
                    watch_review_actions WHERE user_id=$1 AND \
                    (payload::jsonb->>'atMs')::bigint >= $4 AND \
                    (payload::jsonb->>'atMs')::bigint < $4+86400000 AND \
                    payload::jsonb->>'action' IN ('admit','episode_good',\
                    'episode_again','episode_hard','episode_easy')))))",
            )
            .bind(user)
            .bind(&action.item_id)
            .bind(admission)
            .bind(day)
            .fetch_all(&mut *tx)
            .await?;
            let mut items: Vec<crate::watch_review::WatchItem> = rows
                .iter()
                .map(|r| -> anyhow::Result<_> {
                    let mut i =
                        serde_json::from_str::<crate::watch_review::WatchItem>(
                            r.get::<&str, _>("payload"),
                        )?;
                    i.due_at_ms = r.get("due_at_ms");
                    i.dismissed = r.get("dismissed");
                    Ok(i)
                })
                .collect::<anyhow::Result<_>>()?;
            let raw: Vec<String> = sqlx::query_scalar(
                "SELECT payload FROM watch_review_actions WHERE user_id=$1 AND \
                     (item_id=ANY($2) OR id=$3) ORDER BY seq",
            )
            .bind(user)
            .bind(items.iter().map(|i|i.id.clone()).collect::<Vec<_>>())
            .bind(action.id.to_string())
            .fetch_all(&mut *tx)
            .await?;
            let actions = raw
                .iter()
                .map(|r| {
                    serde_json::from_str::<crate::watch_review::WatchAction>(r)
                })
                .collect::<Result<Vec<_>, _>>()?;
            crate::watch_review::fold_actions(&mut items, &actions);
            let Some(index) = items.iter().position(|i| i.id == action.item_id)
            else {
                return Ok(None);
            };
            if let Some(old) = actions.iter().find(|a| a.id == action.id) {
                anyhow::ensure!(
                    old.item_id == action.item_id
                        && old.action == action.action,
                    "Action ID already used for a different action"
                );
                return Ok(Some(items[index].clone()));
            }
            if action.action == "admit"
                && items[index].state == "scheduled"
                && !items[index].dismissed
            {
                return Ok(Some(items[index].clone()));
            }
            anyhow::ensure!(
                !source_retired(&mut tx, user, &items[index]).await?
                    || matches!(
                        action.action.as_str(),
                        "dismiss"
                            | "already_known"
                            | "undo_known"
                            | "remove_bookmark"
                    ),
                "The source transcript changed; sync reviews before continuing"
            );
            crate::watch_review::check_admission(
                &items,
                &actions,
                &action,
                daily_limit,
            )
            .map_err(anyhow::Error::msg)?;
            crate::watch_review::apply_action(&mut items[index], &action)
                .map_err(anyhow::Error::msg)?;
            sqlx::query(
                "INSERT INTO watch_review_actions(user_id,id,item_id,payload) \
                     VALUES($1,$2,$3,$4)",
            )
            .bind(user)
            .bind(action.id.to_string())
            .bind(&action.item_id)
            .bind(serde_json::to_string(&action)?)
            .execute(&mut *tx)
            .await?;
            if let Some(event) =
                crate::watch_review::word_action(&items[index], &action)
            {
                sqlx::query(
                    "INSERT INTO learning_actions(id,user_id,kind,\
                    lang,lemma,pos,source,interval_days,occurred_at_ms,\
                        created_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) \
                            ON CONFLICT(id) DO NOTHING",
                )
                .bind(&event.id)
                .bind(user)
                .bind(event.kind.as_str())
                .bind(&event.lang)
                .bind(&event.lemma)
                .bind(&event.pos)
                .bind(&event.source)
                .bind(event.interval_days)
                .bind(event.occurred_at_ms)
                .bind(event.created_at_ms)
                .execute(&mut *tx)
                .await?;
            }
            if crate::watch_review::records_knowledge(&items[index], &action) {
                {
                    let mut k =
                        crate::review_pipeline::confirmed_item(&items[index]);
                    if action.action == "learn" {
                        k.source = "learning".into();
                    }
                    if action.action == "undo_known" {
                        k.source = "undone".into();
                    }
                    sqlx::query(
                        "INSERT INTO \
                         review_knowledge_revision(user_id,revision) \
                         VALUES($1,1) ON CONFLICT(user_id) DO UPDATE SET \
                         revision=review_knowledge_revision.revision+1",
                    )
                    .bind(user)
                    .execute(&mut *tx)
                    .await?;
                    sqlx::query(
                        "INSERT INTO \
                         review_vocabulary(user_id,id,forms,payload) \
                         VALUES($1,$2,$3,$4) ON CONFLICT(user_id,id) DO UPDATE \
                         SET forms=EXCLUDED.forms,payload=EXCLUDED.payload",
                    )
                    .bind(user)
                    .bind(&k.id)
                    .bind(&k.forms)
                    .bind(serde_json::to_string(&k)?)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            tx.commit().await?;
            Ok(Some(items[index].clone()))
        }

        async fn target_profile_get(
            &self,
            key: &str,
        ) -> anyhow::Result<Option<String>> {
            Ok(sqlx::query_scalar(
                "SELECT payload::text FROM episode_profiles \
                 WHERE profile_key=$1",
            )
            .bind(key)
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?)
        }
        async fn target_profile_put(
            &self,
            key: &str,
            payload: &str,
        ) -> anyhow::Result<()> {
            sqlx::query(
                "INSERT INTO episode_profiles(profile_key,payload) \
                 VALUES($1,$2::jsonb) ON CONFLICT(profile_key) DO UPDATE SET \
                 payload=EXCLUDED.payload",
            )
            .bind(key)
            .bind(payload)
            .persistent(false)
            .execute(&self.pool)
            .await?;
            Ok(())
        }
        async fn target_season_profiles(
            &self,
            prefix: &str,
        ) -> anyhow::Result<Vec<(String, String)>> {
            Ok(sqlx::query_as(
                "SELECT profile_key, payload::text FROM \
                 episode_profiles WHERE starts_with(profile_key, $1) ORDER BY \
                 profile_key LIMIT 1000",
            )
            .bind(prefix)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?)
        }
        async fn target_feedback(
            &self,
            user: &str,
            lang: &str,
            tmdb: i64,
        ) -> anyhow::Result<Vec<LearningAction>> {
            let rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, \
                 interval_days, occurred_at_ms, created_at_ms FROM \
                 learning_actions WHERE user_id = $1 AND source LIKE $2 \
                 AND kind = 'target_dismissed_not_this' ORDER BY \
                 occurred_at_ms, id",
            )
            .bind(user)
            .bind(format!("episode:{tmdb}:S%"))
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            // Match older and offline actions that carry regional track tags.
            let base = crate::routes::base_lang(lang);
            Ok(rows
                .iter()
                .map(row_to_action)
                .filter(|action| crate::routes::base_lang(&action.lang) == base)
                .collect())
        }
        async fn target_pick_get(
            &self,
            user: &str,
            key: &str,
        ) -> anyhow::Result<Option<String>> {
            Ok(sqlx::query_scalar(
                "SELECT payload::text FROM episode_targets \
                 WHERE user_id=$1 AND episode_key=$2",
            )
            .bind(user)
            .bind(key)
            .persistent(false)
            .fetch_optional(&self.pool)
            .await?)
        }
        async fn target_pick_put(
            &self,
            user: &str,
            key: &str,
            payload: &str,
        ) -> anyhow::Result<()> {
            sqlx::query(
                "INSERT INTO \
                 episode_targets(user_id,episode_key,payload) \
                 VALUES($1,$2,$3::jsonb) ON CONFLICT(user_id,episode_key) DO \
                 UPDATE SET payload=EXCLUDED.payload",
            )
            .bind(user)
            .bind(key)
            .bind(payload)
            .persistent(false)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        /// One multi-row `UNNEST` INSERT per stream — not one INSERT per event.
        ///
        /// The per-row version was O(batch) sequential round trips on a link
        /// this file measures at ~299ms RTT. Harmless at steady state (a few
        /// events per push) and fatal for a backlog: a client that had been
        /// offline for weeks pushed ~950 events, ingest took ~155s, the
        /// client's HTTP timeout fired first, and — since the ack only ever
        /// follows a push the client SAW succeed — the same batch re-pushed
        /// every cycle forever. The outbox never drained; the only trace was
        /// identical 250KB 200-OK pushes a minute apart in the request log.
        /// With UNNEST the whole batch is at most four round trips.
        ///
        /// Column order: each array is filled in one pass per stream directly
        /// below its column list — keep the `.bind` order and the SELECT's
        /// `UNNEST` order in lockstep with the column list when editing.
        async fn ingest(
            &self,
            user_id: &str,
            batch: EventBatch,
        ) -> anyhow::Result<PushResponse> {
            self.deallocate_all().await?;
            let mut tx = self.pool.begin().await?;
            let mut stored = 0usize;
            let changes_knowledge =
                batch.actions.iter().any(is_word_correction);
            if changes_knowledge {
                sqlx::query(
                    "SELECT pg_advisory_xact_lock(hashtextextended($1,42))",
                )
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
            }

            if !batch.encounters.is_empty() {
                let n = batch.encounters.len();
                let (
                    mut id,
                    mut lang,
                    mut surface,
                    mut reading,
                    mut pos,
                    mut source,
                    mut ctx,
                    mut gloss,
                    mut dwell,
                    mut occurred,
                    mut created,
                ) = (
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                );
                for e in &batch.encounters {
                    id.push(e.id.clone());
                    lang.push(e.lang.clone());
                    surface.push(e.surface.clone());
                    reading.push(e.reading.clone());
                    pos.push(e.pos.clone());
                    source.push(e.source.clone());
                    ctx.push(e.encounter_context.as_str().to_string());
                    gloss.push(e.gloss.clone());
                    dwell.push(e.hover_dwell_ms);
                    occurred.push(e.occurred_at_ms);
                    created.push(e.created_at_ms);
                }
                let res = sqlx::query(
                    // The SELECT list is explicit and mirrors the INSERT column
                    // list one-for-one — INSERT maps positionally, so a `u.*`
                    // with `$2` appended would shift every column by one.
                    "INSERT INTO token_encounters
                       (id, user_id, lang, surface, reading, pos, source, \
                        encounter_context, gloss, hover_dwell_ms, \
                        occurred_at_ms, created_at_ms)
                     SELECT u.id, $2, u.lang, u.surface, u.reading, u.pos, \
                      u.source, u.encounter_context, u.gloss, \
                      u.hover_dwell_ms, u.occurred_at_ms, u.created_at_ms
                     FROM UNNEST
                       ($1::text[], $3::text[], $4::text[], $5::text[], \
                        $6::text[], $7::text[], $8::text[], $9::text[], \
                        $10::bigint[], $11::bigint[], $12::bigint[])
                       AS u(id, lang, surface, reading, pos, source, \
                        encounter_context, gloss, hover_dwell_ms, \
                        occurred_at_ms, created_at_ms)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&id)
                .bind(user_id)
                .bind(&lang)
                .bind(&surface)
                .bind(&reading)
                .bind(&pos)
                .bind(&source)
                .bind(&ctx)
                .bind(&gloss)
                .bind(&dwell)
                .bind(&occurred)
                .bind(&created)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }

            if !batch.actions.is_empty() {
                let n = batch.actions.len();
                let (
                    mut id,
                    mut kind,
                    mut lang,
                    mut lemma,
                    mut pos,
                    mut source,
                    mut interval,
                    mut occurred,
                    mut created,
                ) = (
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                );
                for a in &batch.actions {
                    id.push(a.id.clone());
                    kind.push(a.kind.as_str().to_string());
                    lang.push(a.lang.clone());
                    lemma.push(a.lemma.clone());
                    pos.push(a.pos.clone());
                    source.push(a.source.clone());
                    interval.push(a.interval_days);
                    occurred.push(a.occurred_at_ms);
                    created.push(a.created_at_ms);
                }
                let res = sqlx::query(
                    "INSERT INTO learning_actions
                       (id, user_id, kind, lang, lemma, pos, source, \
                        interval_days, occurred_at_ms, created_at_ms)
                     SELECT u.id, $2, u.kind, u.lang, u.lemma, u.pos, \
                      u.source, u.interval_days, u.occurred_at_ms, \
                      u.created_at_ms
                     FROM UNNEST
                       ($1::text[], $3::text[], $4::text[], $5::text[], \
                        $6::text[], $7::text[], $8::bigint[], $9::bigint[], \
                        $10::bigint[])
                       AS u(id, kind, lang, lemma, pos, source, interval_days, \
                        occurred_at_ms, created_at_ms)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&id)
                .bind(user_id)
                .bind(&kind)
                .bind(&lang)
                .bind(&lemma)
                .bind(&pos)
                .bind(&source)
                .bind(&interval)
                .bind(&occurred)
                .bind(&created)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
                if changes_knowledge && res.rows_affected() > 0 {
                    sqlx::query(
                        "INSERT INTO \
                         review_knowledge_revision(user_id,revision) \
                         VALUES($1,1) ON CONFLICT(user_id) DO UPDATE SET \
                         revision=review_knowledge_revision.revision+1",
                    )
                    .bind(user_id)
                    .execute(&mut *tx)
                    .await?;
                }
            }

            // Clamped, never rejected: the daemon outbox retries until it is
            // acked, so refusing a row would wedge that client's queue forever.
            // A row left with no credit is skipped but still counted as stored,
            // so the client acks it and moves on.
            let mut sessions = Vec::with_capacity(batch.sessions.len());
            for s in &batch.sessions {
                let mut s = s.clone();
                if s.sanitize(now_ms()) {
                    sessions.push(s);
                } else {
                    stored += 1;
                }
            }
            if !sessions.is_empty() {
                let n = sessions.len();
                let (
                    mut id,
                    mut kind,
                    mut lang,
                    mut source,
                    mut engaged,
                    mut started,
                    mut ended,
                    mut tz,
                    mut speaking,
                    mut spoken,
                    mut gloss_mode,
                    mut created,
                ) = (
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                );
                for s in &sessions {
                    id.push(s.id.clone());
                    kind.push(s.kind.as_str().to_string());
                    lang.push(s.lang.clone());
                    source.push(s.source.clone());
                    engaged.push(s.engaged_ms);
                    started.push(s.started_at_ms);
                    ended.push(s.ended_at_ms);
                    tz.push(s.tz_offset_min);
                    speaking.push(s.speaking_ms);
                    spoken.push(s.spoken_token_count);
                    gloss_mode
                        .push(s.gloss_mode.map(|m| m.as_str().to_string()));
                    created.push(s.created_at_ms);
                }
                let res = sqlx::query(
                    "INSERT INTO engagement_sessions
                       (id, user_id, kind, lang, source, engaged_ms, \
                        started_at_ms, ended_at_ms, tz_offset_min,
                        speaking_ms, spoken_token_count, gloss_mode, \
                         created_at_ms)
                     SELECT u.id, $2, u.kind, u.lang, u.source, u.engaged_ms, \
                      u.started_at_ms, u.ended_at_ms, u.tz_offset_min,
                            u.speaking_ms, u.spoken_token_count, u.gloss_mode, \
                             u.created_at_ms
                     FROM UNNEST
                       ($1::text[], $3::text[], $4::text[], $5::text[], \
                        $6::bigint[], $7::bigint[], $8::bigint[], $9::int[], \
                        $10::bigint[], $11::bigint[], $12::text[], \
                        $13::bigint[])
                       AS u(id, kind, lang, source, engaged_ms, started_at_ms, \
                        ended_at_ms, tz_offset_min, speaking_ms, \
                        spoken_token_count, gloss_mode, created_at_ms)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&id)
                .bind(user_id)
                .bind(&kind)
                .bind(&lang)
                .bind(&source)
                .bind(&engaged)
                .bind(&started)
                .bind(&ended)
                .bind(&tz)
                .bind(&speaking)
                .bind(&spoken)
                .bind(&gloss_mode)
                .bind(&created)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }

            if !batch.reviews.is_empty() {
                let n = batch.reviews.len();
                let (
                    mut id,
                    mut lang,
                    mut lemma,
                    mut sense_key,
                    mut gloss,
                    mut direction,
                    mut rating,
                    mut selection,
                    mut occurred,
                    mut created,
                ) = (
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                    Vec::with_capacity(n),
                );
                for r in &batch.reviews {
                    id.push(r.id.clone());
                    lang.push(r.lang.clone());
                    lemma.push(r.lemma.clone());
                    sense_key.push(r.sense_key.clone());
                    gloss.push(r.gloss.clone());
                    direction.push(r.direction.as_str().to_string());
                    rating.push(r.rating as i16);
                    selection.push(r.selection.map(|s| s.as_str().to_string()));
                    occurred.push(r.occurred_at_ms);
                    created.push(r.created_at_ms);
                }
                let res = sqlx::query(
                    "INSERT INTO review_events
                       (id, user_id, lang, lemma, sense_key, gloss, direction, \
                        rating, selection, occurred_at_ms, created_at_ms)
                     SELECT u.id, $2, u.lang, u.lemma, u.sense_key, u.gloss, \
                      u.direction, u.rating, u.selection, u.occurred_at_ms, \
                      u.created_at_ms
                     FROM UNNEST
                       ($1::text[], $3::text[], $4::text[], $5::text[], \
                        $6::text[], $7::text[], $8::smallint[], $9::text[], \
                        $10::bigint[], $11::bigint[])
                       AS u(id, lang, lemma, sense_key, gloss, direction, \
                        rating, selection, occurred_at_ms, created_at_ms)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&id)
                .bind(user_id)
                .bind(&lang)
                .bind(&lemma)
                .bind(&sense_key)
                .bind(&gloss)
                .bind(&direction)
                .bind(&rating)
                .bind(&selection)
                .bind(&occurred)
                .bind(&created)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            let max_seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(last_value, 0) FROM events_seq",
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(0);
            tx.commit().await?;
            Ok(PushResponse { stored, max_seq })
        }

        async fn word_history(
            &self,
            user: &str,
            lang: &str,
            term: &str,
        ) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
            let encounters = sqlx::query(
                "SELECT id,lang,surface,reading,pos,source,encounter_context,
                    gloss,hover_dwell_ms,occurred_at_ms,created_at_ms
                 FROM (
                   (SELECT * FROM token_encounters
                    WHERE user_id=$1 AND lang=$2 AND surface=$3
                    ORDER BY occurred_at_ms DESC, id DESC LIMIT 100)
                   UNION ALL
                   (SELECT * FROM token_encounters
                    WHERE user_id=$1 AND lang=$2 AND surface<>$3
                    ORDER BY occurred_at_ms DESC, id DESC LIMIT 500)
                 ) AS candidates
                 ORDER BY occurred_at_ms DESC, id DESC",
            )
            .bind(user)
            .bind(lang)
            .bind(term)
            .fetch_all(&self.pool)
            .await?;
            let ratings = sqlx::query(
                "SELECT id,lang,lemma,sense_key,gloss,direction,rating,
                    selection,
                    occurred_at_ms,created_at_ms
                 FROM review_events
                 WHERE user_id=$1 AND lang=$2 AND lemma=$3
                 ORDER BY occurred_at_ms DESC, id DESC LIMIT 100",
            )
            .bind(user)
            .bind(lang)
            .bind(term)
            .fetch_all(&self.pool)
            .await?;
            Ok((
                encounters.iter().map(row_to_encounter).collect(),
                ratings.iter().map(row_to_review).collect(),
            ))
        }

        async fn streams(
            &self,
            user_id: &str,
            lang: &str,
        ) -> anyhow::Result<Streams> {
            self.deallocate_all().await?;
            let enc_rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, \
                 encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
                 created_at_ms
                 FROM token_encounters WHERE user_id = $1 AND lang = $2 ORDER \
                  BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let act_rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, interval_days, \
                 occurred_at_ms, created_at_ms
                 FROM learning_actions WHERE user_id = $1 AND lang = $2 ORDER \
                  BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let rev_rows = sqlx::query(
                "SELECT id, lang, lemma, sense_key, gloss, direction, rating, \
                 selection, occurred_at_ms, created_at_ms
                 FROM review_events WHERE user_id = $1 AND lang = $2 ORDER BY \
                  occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            Ok((
                enc_rows.iter().map(row_to_encounter).collect(),
                act_rows.iter().map(row_to_action).collect(),
                rev_rows.iter().map(row_to_review).collect(),
            ))
        }

        async fn streams_since(
            &self,
            user_id: &str,
            lang: &str,
            after_seq: i64,
        ) -> anyhow::Result<StreamDelta> {
            let started = std::time::Instant::now();
            let mut tx = self
                .pool
                .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
                .await?;
            // One MVCC snapshot: concurrent ingest cannot make the count and
            // the event streams describe different committed states.
            let enc_rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, \
                     encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
                     created_at_ms, seq
                     FROM token_encounters WHERE user_id = $1 AND lang = $2 \
                      AND seq > $3 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .bind(after_seq)
            .persistent(false)
            .fetch_all(&mut *tx)
            .await?;
            let act_rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, interval_days, \
                     occurred_at_ms, created_at_ms, seq
                     FROM learning_actions WHERE user_id = $1 AND lang = $2 \
                      AND seq > $3 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .bind(after_seq)
            .persistent(false)
            .fetch_all(&mut *tx)
            .await?;
            let rev_rows = sqlx::query(
                "SELECT id, lang, lemma, sense_key, gloss, direction, \
                     rating, selection, occurred_at_ms, created_at_ms, seq
                     FROM review_events WHERE user_id = $1 AND lang = $2 AND \
                      seq > $3 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .bind(after_seq)
            .persistent(false)
            .fetch_all(&mut *tx)
            .await?;
            let total_rows =
                // One aggregate over all three tables, so a skipped row is
                // caught however it was skipped. Each predicate rides the
                // existing (user_id, lang, occurred_at_ms) index.
                sqlx::query_scalar::<_, i64>(
                    "SELECT (SELECT COUNT(*) FROM token_encounters WHERE \
                     user_id = $1 AND lang = $2)
                          + (SELECT COUNT(*) FROM learning_actions  WHERE \
                           user_id = $1 AND lang = $2)
                          + (SELECT COUNT(*) FROM review_events     WHERE \
                           user_id = $1 AND lang = $2)",
                )
                .bind(user_id)
                .bind(lang)
                .persistent(false)
                .fetch_one(&mut *tx).await?;
            tx.commit().await?;
            crate::savi_info!(
                "db_read family=event_streams rows={} \
                 data_row_bytes_estimate={} full={} elapsed_ms={}",
                enc_rows.len() + act_rows.len() + rev_rows.len(),
                data_row_bytes(&enc_rows)
                    + data_row_bytes(&act_rows)
                    + data_row_bytes(&rev_rows),
                after_seq == i64::MIN,
                started.elapsed().as_millis()
            );

            let max_seq = enc_rows
                .iter()
                .chain(act_rows.iter())
                .chain(rev_rows.iter())
                .map(|r| r.get::<i64, _>("seq"))
                .max()
                .unwrap_or(after_seq)
                .max(after_seq);

            Ok(StreamDelta {
                streams: (
                    enc_rows.iter().map(row_to_encounter).collect(),
                    act_rows.iter().map(row_to_action).collect(),
                    rev_rows.iter().map(row_to_review).collect(),
                ),
                max_seq,
                total_rows,
            })
        }

        async fn event_watermark(
            &self,
            user_id: &str,
            lang: &str,
        ) -> anyhow::Result<(Option<i64>, i64)> {
            // ONE round trip, and deliberately NO `deallocate_all` before it.
            //
            // That call exists because Supabase's transaction pooler
            // multiplexes backends and sqlx's NAMED prepared statements collide
            // across them. `.persistent(false)` uses the unnamed statement
            // instead, which cannot collide — so this query needs no
            // slate-clearing, and the warm read path costs exactly one round
            // trip rather than two.
            //
            // Both halves come from one statement because the point is the
            // round trip, not the work: each is an index-only scan the server
            // does in single-digit milliseconds, while a second trip to ask the
            // other half would cost a full RTT.
            let row: (Option<i64>, i64) = sqlx::query_as(
                "SELECT GREATEST(
                          (SELECT MAX(seq) FROM token_encounters WHERE user_id \
                           = $1 AND lang = $2),
                          (SELECT MAX(seq) FROM learning_actions  WHERE \
                           user_id = $1 AND lang = $2),
                          (SELECT MAX(seq) FROM review_events     WHERE \
                           user_id = $1 AND lang = $2)
                        ),
                        (SELECT COUNT(*) FROM token_encounters WHERE user_id = \
                         $1 AND lang = $2)
                      + (SELECT COUNT(*) FROM learning_actions  WHERE user_id \
                       = $1 AND lang = $2)
                      + (SELECT COUNT(*) FROM review_events     WHERE user_id \
                       = $1 AND lang = $2)",
            )
            .bind(user_id)
            .bind(lang)
            .persistent(false)
            .fetch_one(&self.pool)
            .await?;
            Ok(row)
        }

        async fn reviewed_lemmas_since(
            &self,
            user_id: &str,
            lang: &str,
            since_ms: i64,
        ) -> anyhow::Result<Vec<String>> {
            // Rides `idx_rev_user_lang (user_id, lang, occurred_at_ms)`
            // exactly. DISTINCT rather than COUNT(DISTINCT) since SV-10: the
            // caller unions these with the words practised in a scene, and two
            // counts cannot be unioned. A day of reviews is a few hundred short
            // rows.
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT DISTINCT lemma FROM review_events
                 WHERE user_id = $1 AND lang = $2 AND occurred_at_ms >= $3",
            )
            .bind(user_id)
            .bind(lang)
            .bind(since_ms)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows)
        }

        async fn scene_practice_surfaces_since(
            &self,
            user_id: &str,
            lang: &str,
            since_ms: i64,
        ) -> anyhow::Result<Vec<String>> {
            // Rides `idx_enc_user_lang (user_id, lang, occurred_at_ms)`; the
            // source filter is a scan of one day's encounters, not of the log.
            // The two LIKEs mirror `is_scene_production` — keep them together.
            let rows: Vec<String> = sqlx::query_scalar(
                "SELECT DISTINCT surface FROM token_encounters
                 WHERE user_id = $1 AND lang = $2 AND occurred_at_ms >= $3
                   AND (source LIKE 'chat:spoken:%' OR source LIKE \
                    'chat:echo:%')",
            )
            .bind(user_id)
            .bind(lang)
            .bind(since_ms)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows)
        }

        async fn sessions(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
        ) -> anyhow::Result<Vec<EngagementSession>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
                 ended_at_ms, tz_offset_min,
                        speaking_ms, spoken_token_count, gloss_mode, \
                         created_at_ms
                 FROM engagement_sessions
                 WHERE user_id = $1
                   AND started_at_ms >= $2 AND started_at_ms < $3
                   AND ($4::text IS NULL OR lang = $4)
                 ORDER BY started_at_ms ASC",
            )
            .bind(user_id)
            .bind(from_ms)
            .bind(to_ms)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows.iter().map(row_to_session).collect())
        }

        async fn deliberate_ambient_sessions(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
            bundles: &[String],
        ) -> anyhow::Result<Vec<EngagementSession>> {
            if bundles.is_empty() {
                return Ok(Vec::new());
            }
            self.deallocate_all().await?;
            // Mirrors `is_deliberate_bundle` + the `ambient:` strip, clause
            // for clause. `starts_with(source, 'ambient:')` keeps the prefix
            // strip case-sensitive like the Rust; the two lowered
            // `starts_with` are the raw and `maccatalyst.`-unwrapped prefix
            // tests (when no wrapper is present the second collapses into the
            // first). No `kind` filter — see the trait doc: the handler's
            // bridge re-checks kind on the PARSED value, unknown-kind rows
            // degrade to ambient there, and forking that fallback into SQL is
            // how the two rules would drift apart.
            let rows = sqlx::query(
                "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
                 ended_at_ms, tz_offset_min,
                        speaking_ms, spoken_token_count, gloss_mode, \
                         created_at_ms
                 FROM engagement_sessions
                 WHERE user_id = $1
                   AND started_at_ms >= $2 AND started_at_ms < $3
                   AND ($4::text IS NULL OR lang = $4)
                   AND source IS NOT NULL
                   AND starts_with(source, 'ambient:')
                   AND EXISTS (
                         SELECT 1 FROM UNNEST($5::text[]) AS d(app)
                         WHERE starts_with(lower(source), 'ambient:' || d.app)
                            OR starts_with(lower(source), \
                             'ambient:maccatalyst.' || d.app)
                       )
                 ORDER BY started_at_ms ASC",
            )
            .bind(user_id)
            .bind(from_ms)
            .bind(to_ms)
            .bind(lang)
            .bind(bundles)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows.iter().map(row_to_session).collect())
        }

        async fn sessions_rolled_up(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
            bucket_ms: i64,
        ) -> anyhow::Result<Vec<EngagementSession>> {
            self.rolled_up_query(user_id, lang, from_ms, to_ms, bucket_ms, None)
                .await
        }

        async fn sessions_rolled_up_by_source_prefix(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
            bucket_ms: i64,
            source_prefix: &str,
        ) -> anyhow::Result<Vec<EngagementSession>> {
            // Filtered in SQL — the entire point (see the trait doc).
            self.rolled_up_query(
                user_id,
                lang,
                from_ms,
                to_ms,
                bucket_ms,
                Some(source_prefix),
            )
            .await
        }

        async fn lemma_state_load(
            &self,
            user_id: &str,
            lang: &str,
            projection_version: i32,
        ) -> anyhow::Result<Option<PersistedProjection>> {
            let started = std::time::Instant::now();
            // A single SELECT supplies one statement-level MVCC snapshot. No
            // serialized transaction round trips or unbounded JSON payload.
            let cursor = sqlx::query(include_str!("snapshot_load.sql"))
                .bind(user_id)
                .bind(lang)
                .bind(projection_version)
                .persistent(false)
                .fetch_optional(&self.pool)
                .await?;
            let Some(cursor) = cursor else {
                return Ok(None);
            };
            macro_rules! columns {
                ($($name:ident: $ty:ty),+ $(,)?) => { $(
                    let $name = cursor.try_get::<Option<Vec<$ty>>,
                     _>(stringify!($name))?.unwrap_or_default();
                )+ };
            }
            columns!(
                s_lemma: String,
                 s_surface_upper: i64,
                 s_surface_total: i64,
                 s_exposures: i64,
                 s_first_seen_ms: Option<i64>,
                 s_last_seen_ms: i64,
                 s_latest_known_at: Option<i64>,
                 s_latest_box_at: Option<i64>,
                 s_bucket_since_ms: Option<i64>,
                 s_mature_since_ms: Option<i64>,
                 s_de_matured_at_ms: Option<i64>
            );
            anyhow::ensure!(
                s_surface_upper.len() == s_lemma.len()
                    && s_surface_total.len() == s_lemma.len()
                    && s_exposures.len() == s_lemma.len()
                    && s_first_seen_ms.len() == s_lemma.len()
                    && s_last_seen_ms.len() == s_lemma.len()
                    && s_latest_known_at.len() == s_lemma.len()
                    && s_latest_box_at.len() == s_lemma.len()
                    && s_bucket_since_ms.len() == s_lemma.len()
                    && s_mature_since_ms.len() == s_lemma.len()
                    && s_de_matured_at_ms.len() == s_lemma.len(),
                "Snapshot columns misaligned"
            );
            columns!(
                n_lemma: String,
                 n_direction: String,
                 n_sense_key: String,
                 n_stability: f64,
                 n_difficulty: f64,
                 n_anchor_ms: i64,
                 n_reviews: i32,
                 n_exposure: i64,
                 n_label: Option<String>
            );
            anyhow::ensure!(
                n_direction.len() == n_lemma.len()
                    && n_sense_key.len() == n_lemma.len()
                    && n_stability.len() == n_lemma.len()
                    && n_difficulty.len() == n_lemma.len()
                    && n_anchor_ms.len() == n_lemma.len()
                    && n_reviews.len() == n_lemma.len()
                    && n_exposure.len() == n_lemma.len()
                    && n_label.len() == n_lemma.len(),
                "Snapshot columns misaligned"
            );
            columns!(
                f_lemma: String,
                 f_surface: String,
                 f_source: Option<String>,
                 f_at_ms: i64
            );
            anyhow::ensure!(
                f_surface.len() == f_lemma.len()
                    && f_source.len() == f_lemma.len()
                    && f_at_ms.len() == f_lemma.len(),
                "Snapshot columns misaligned"
            );
            columns!(e_lemma: String, e_day: i64);
            anyhow::ensure!(
                e_day.len() == e_lemma.len(),
                "Snapshot columns misaligned"
            );
            columns!(r_lemma: String, r_day: i64);
            anyhow::ensure!(
                r_day.len() == r_lemma.len(),
                "Snapshot columns misaligned"
            );
            columns!(l_lemma: String, l_scene_id: String);
            anyhow::ensure!(
                l_scene_id.len() == l_lemma.len(),
                "Snapshot columns misaligned"
            );
            crate::savi_info!(
                "db_read family=projection_snapshot rows={} \
                 data_row_bytes_estimate={} elapsed_ms={}",
                s_lemma.len()
                    + n_lemma.len()
                    + f_lemma.len()
                    + e_lemma.len()
                    + r_lemma.len()
                    + l_lemma.len(),
                data_row_bytes(std::slice::from_ref(&cursor)),
                started.elapsed().as_millis()
            );

            let mut rows: std::collections::BTreeMap<
                String,
                crate::lemma_state::LemmaRow,
            > = Default::default();
            for (i, lemma) in s_lemma.iter().enumerate() {
                let maturity =
                    match (s_mature_since_ms[i], s_de_matured_at_ms[i]) {
                        (Some(at), _) => Some((true, at)),
                        (None, Some(at)) => Some((false, at)),
                        (None, None) => None,
                    };
                rows.insert(
                    lemma.clone(),
                    crate::lemma_state::LemmaRow {
                        lemma: lemma.clone(),
                        cards: Default::default(),
                        surface_upper: s_surface_upper[i] as u64,
                        surface_total: s_surface_total[i] as u64,
                        encountered_as: Vec::new(),
                        review_days: Vec::new(),
                        agg: savi_core::vocab::LemmaAgg {
                            knowledge_bucket: None,
                            exposures: s_exposures[i] as u64,
                            exposure_days: Default::default(),
                            first_seen_ms: s_first_seen_ms[i],
                            last_seen_ms: s_last_seen_ms[i],
                            latest_known_at: s_latest_known_at[i],
                            latest_box_at: s_latest_box_at[i],
                            bucket_since_ms: s_bucket_since_ms[i],
                        },
                        maturity,
                        scene_lapses: Vec::new(),
                    },
                );
            }
            for (i, lemma) in n_lemma.iter().enumerate() {
                let Some(row) = rows.get_mut(lemma) else {
                    continue;
                };
                let Some(direction) =
                    savi_core::review::Direction::parse(&n_direction[i])
                else {
                    continue;
                };
                let cards = row.cards.entry(direction).or_default();
                let key = &n_sense_key[i];
                cards.senses.insert(
                    key.clone(),
                    savi_core::review::PairState {
                        stability: n_stability[i],
                        difficulty: n_difficulty[i],
                        anchor_ms: n_anchor_ms[i],
                        reviews: n_reviews[i] as u32,
                    },
                );
                cards.exposure.insert(key.clone(), n_exposure[i] as u64);
                if let Some(label) = &n_label[i] {
                    cards.labels.insert(key.clone(), label.clone());
                }
            }
            for (i, lemma) in f_lemma.iter().enumerate() {
                if let Some(row) = rows.get_mut(lemma) {
                    row.encountered_as.push(savi_core::review::EncounterRef {
                        surface: f_surface[i].clone(),
                        source: f_source[i].clone(),
                        at_ms: f_at_ms[i],
                    });
                }
            }
            for (i, lemma) in e_lemma.iter().enumerate() {
                if let Some(row) = rows.get_mut(lemma) {
                    row.agg.exposure_days.insert(e_day[i]);
                }
            }
            for (i, lemma) in r_lemma.iter().enumerate() {
                if let Some(row) = rows.get_mut(lemma) {
                    row.review_days.push(r_day[i]);
                }
            }

            for (i, lemma) in l_lemma.iter().enumerate() {
                if let Some(row) = rows.get_mut(lemma) {
                    row.scene_lapses.push(l_scene_id[i].clone());
                }
            }

            // A cursor claiming folded events while NO lemma rows exist is
            // torn state, not an empty deck — and serving it would be silently
            // catastrophic: the delta path would fold only events above that
            // watermark onto an EMPTY deck, and the completeness guard would
            // pass (folded_rows + 0 == total), so a near-empty projection would
            // look authoritative.
            //
            // Observed in the wild: migration 0015 originally dropped
            // `lemma_state` on every startup but never the cursor, leaving
            // exactly this shape. Re-folding is always correct, so prefer it.
            let folded_rows: i64 = cursor.get("folded_rows");
            let rows: Vec<_> = rows.into_values().collect();
            if rows.is_empty() && folded_rows > 0 {
                savi_warn!(
                    "lemma_state cursor claims {folded_rows} folded events but \
                     no rows — \
                     re-folding from the log"
                );
                return Ok(None);
            }

            Ok(Some(PersistedProjection {
                rows,
                folded_through_seq: cursor.get("folded_through_seq"),
                folded_rows,
                max_occurred_at_ms: cursor.get("max_occurred_at_ms"),
            }))
        }

        async fn lemma_state_save(
            &self,
            user_id: &str,
            lang: &str,
            projection: &PersistedProjection,
            projection_version: i32,
        ) -> anyhow::Result<SnapshotSave> {
            let mut tx = self.pool.begin().await?;
            sqlx::query("SET LOCAL lock_timeout = '5s'")
                .persistent(false)
                .execute(&mut *tx)
                .await?;
            // A process-local build lock cannot serialize writers in other
            // replicas, or a detached persist from a previous build.
            let key = serde_json::to_string(&(user_id, lang))?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 736284))",
            )
            .bind(key)
            .persistent(false)
            .execute(&mut *tx)
            .await?;
            let previous = sqlx::query(
                "SELECT folded_through_seq, \
                 folded_rows, max_occurred_at_ms, projection_version FROM \
                 lemma_state_cursor WHERE user_id=$1 AND lang=$2",
            )
            .bind(user_id)
            .bind(lang)
            .persistent(false)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some(previous) = previous {
                // seq is NOT commit order. A late lower-seq commit can increase
                // count while max(seq) stays fixed. Incomparable cursors cannot
                // safely replace one another; leave the cache and rebuild
                // later.
                if !snapshot_can_replace(
                    projection,
                    projection_version,
                    previous.try_get("projection_version")?,
                    previous.try_get("folded_rows")?,
                    previous.try_get("folded_through_seq")?,
                    previous.try_get("max_occurred_at_ms")?,
                ) {
                    if projection_version
                        == previous.try_get::<i32, _>("projection_version")?
                    {
                        // A rejected same-version cursor can be a late
                        // publisher or an intentional event repair. Keep the
                        // fence, but surface every regressing dimension with an
                        // actionable server-log key. Server logs permit account
                        // IDs (docs/operations/observability.md); this is never
                        // sent to
                        // product analytics.
                        savi_warn!(
                            "snapshot_publication_rejected \
                             reason=cursor_regressed user_id={:?} lang={:?} \
                             incoming_rows={} stored_rows={} incoming_seq={} \
                             stored_seq={} incoming_max_at={} stored_max_at={} \
                             repair_required_if_repeated=true",
                            user_id,
                            lang,
                            projection.folded_rows,
                            previous.try_get::<i64, _>("folded_rows")?,
                            projection.folded_through_seq,
                            previous.try_get::<i64, _>("folded_through_seq")?,
                            projection.max_occurred_at_ms,
                            previous.try_get::<i64, _>("max_occurred_at_ms")?
                        );
                    }
                    tx.rollback().await?;
                    return Ok(SnapshotSave::Superseded);
                }
            }

            // Replace wholesale, in ONE transaction: the rows are a snapshot of
            // a single fold, and a partial write would leave one fold's lemma
            // state beside another fold's cursor — which reads as complete and
            // is not. The cursor is written last, so a crash mid-write leaves
            // no cursor and the next read simply re-folds.
            for table in [
                "lemma_state",
                "lemma_sense_state",
                "lemma_form",
                "lemma_exposure_day",
                "lemma_review_day",
                "lemma_scene_lapse",
            ] {
                sqlx::query(&format!(
                    "DELETE FROM {table} WHERE user_id = $1 AND lang = $2"
                ))
                .bind(user_id)
                .bind(lang)
                .persistent(false)
                .execute(&mut *tx)
                .await?;
            }

            // Column-per-vector + UNNEST: one statement per table however many
            // lemmas there are. Row-at-a-time INSERTs would be thousands of
            // round trips on a real deck.
            let mut lemmas = Vec::new();
            let (mut s_upper, mut s_total, mut exposures) =
                (Vec::new(), Vec::new(), Vec::new());
            let (mut first_seen, mut last_seen) = (Vec::new(), Vec::new());
            let (mut known_at, mut box_at) = (Vec::new(), Vec::new());
            let (mut bucket_since, mut mature_since, mut de_matured) =
                (Vec::new(), Vec::new(), Vec::new());
            for row in &projection.rows {
                lemmas.push(row.lemma.clone());
                s_upper.push(row.surface_upper as i64);
                s_total.push(row.surface_total as i64);
                exposures.push(row.agg.exposures as i64);
                first_seen.push(row.agg.first_seen_ms);
                last_seen.push(row.agg.last_seen_ms);
                known_at.push(row.agg.latest_known_at);
                box_at.push(row.agg.latest_box_at);
                bucket_since.push(row.agg.bucket_since_ms);
                // Exclusive by construction — the row records which side of
                // the maturity line the lemma last crossed to.
                mature_since
                    .push(row.maturity.and_then(|(m, at)| m.then_some(at)));
                de_matured
                    .push(row.maturity.and_then(|(m, at)| (!m).then_some(at)));
            }
            if !lemmas.is_empty() {
                sqlx::query(
                    "INSERT INTO lemma_state
                       (user_id, lang, lemma, surface_upper, surface_total, \
                        exposures,
                        first_seen_ms, last_seen_ms, latest_known_at, \
                         latest_box_at,
                        bucket_since_ms, mature_since_ms, de_matured_at_ms)
                     SELECT $1, $2, * FROM UNNEST($3::text[], $4::bigint[], \
                      $5::bigint[],
                        $6::bigint[], $7::bigint[], $8::bigint[], \
                         $9::bigint[], $10::bigint[],
                        $11::bigint[], $12::bigint[], $13::bigint[])",
                )
                .bind(user_id)
                .bind(lang)
                .bind(&lemmas)
                .bind(&s_upper)
                .bind(&s_total)
                .bind(&exposures)
                .bind(&first_seen)
                .bind(&last_seen)
                .bind(&known_at)
                .bind(&box_at)
                .bind(&bucket_since)
                .bind(&mature_since)
                .bind(&de_matured)
                .persistent(false)
                .execute(&mut *tx)
                .await?;
            }

            let (mut sl, mut sd, mut sk) = (Vec::new(), Vec::new(), Vec::new());
            let (mut stab, mut diff, mut anchor) =
                (Vec::new(), Vec::new(), Vec::new());
            let (mut revs, mut expo, mut labels) =
                (Vec::new(), Vec::new(), Vec::new());
            for row in &projection.rows {
                for (direction, cards) in &row.cards {
                    for (key, state) in &cards.senses {
                        sl.push(row.lemma.clone());
                        sd.push(direction.as_str().to_string());
                        sk.push(key.clone());
                        stab.push(state.stability);
                        diff.push(state.difficulty);
                        anchor.push(state.anchor_ms);
                        revs.push(state.reviews as i32);
                        expo.push(
                            cards.exposure.get(key).copied().unwrap_or(0)
                                as i64,
                        );
                        labels.push(cards.labels.get(key).cloned());
                    }
                }
            }
            if !sl.is_empty() {
                sqlx::query(
                    "INSERT INTO lemma_sense_state
                       (user_id, lang, lemma, direction, sense_key, stability, \
                        difficulty,
                        anchor_ms, reviews, exposure, label)
                     SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[], \
                      $5::text[],
                        $6::float8[], $7::float8[], $8::bigint[], $9::int[], \
                         $10::bigint[],
                        $11::text[])",
                )
                .bind(user_id)
                .bind(lang)
                .bind(&sl)
                .bind(&sd)
                .bind(&sk)
                .bind(&stab)
                .bind(&diff)
                .bind(&anchor)
                .bind(&revs)
                .bind(&expo)
                .bind(&labels)
                .persistent(false)
                .execute(&mut *tx)
                .await?;
            }

            let (mut fl, mut fs, mut fp) = (Vec::new(), Vec::new(), Vec::new());
            let (mut fsrc, mut fat) = (Vec::new(), Vec::new());
            for row in &projection.rows {
                for (i, form) in row.encountered_as.iter().enumerate() {
                    fl.push(row.lemma.clone());
                    fs.push(form.surface.clone());
                    fp.push(i as i16);
                    fsrc.push(form.source.clone());
                    fat.push(form.at_ms);
                }
            }
            if !fl.is_empty() {
                sqlx::query(
                    "INSERT INTO lemma_form (user_id, lang, lemma, surface, \
                     position, source, at_ms)
                     SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[], \
                      $5::smallint[],
                        $6::text[], $7::bigint[])",
                )
                .bind(user_id)
                .bind(lang)
                .bind(&fl)
                .bind(&fs)
                .bind(&fp)
                .bind(&fsrc)
                .bind(&fat)
                .persistent(false)
                .execute(&mut *tx)
                .await?;
            }

            for (table, pick) in
                [("lemma_exposure_day", true), ("lemma_review_day", false)]
            {
                let (mut dl, mut dd) = (Vec::new(), Vec::new());
                for row in &projection.rows {
                    let days: Vec<i64> = if pick {
                        row.agg.exposure_days.iter().copied().collect()
                    } else {
                        row.review_days.clone()
                    };
                    for day in days {
                        dl.push(row.lemma.clone());
                        dd.push(day);
                    }
                }
                if !dl.is_empty() {
                    sqlx::query(&format!(
                        "INSERT INTO {table} (user_id, lang, lemma, day)
                         SELECT $1, $2, * FROM UNNEST($3::text[], $4::bigint[])"
                    ))
                    .bind(user_id)
                    .bind(lang)
                    .bind(&dl)
                    .bind(&dd)
                    .persistent(false)
                    .execute(&mut *tx)
                    .await?;
                }
            }

            let (mut ll, mut ls) = (Vec::new(), Vec::new());
            for row in &projection.rows {
                for scene in &row.scene_lapses {
                    ll.push(row.lemma.clone());
                    ls.push(scene.clone());
                }
            }
            if !ll.is_empty() {
                sqlx::query(
                    "INSERT INTO lemma_scene_lapse (user_id, lang, lemma, \
                     scene_id)
                     SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[])",
                )
                .bind(user_id)
                .bind(lang)
                .bind(&ll)
                .bind(&ls)
                .execute(&mut *tx)
                .await?;
            }

            sqlx::query(
                "INSERT INTO lemma_state_cursor
                   (user_id, lang, folded_through_seq, folded_rows,
                    max_occurred_at_ms, projection_version, updated_at_ms)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 ON CONFLICT (user_id, lang) DO UPDATE SET
                   folded_through_seq = EXCLUDED.folded_through_seq,
                   folded_rows        = EXCLUDED.folded_rows,
                   max_occurred_at_ms = EXCLUDED.max_occurred_at_ms,
                   projection_version = EXCLUDED.projection_version,
                   updated_at_ms      = EXCLUDED.updated_at_ms",
            )
            .bind(user_id)
            .bind(lang)
            .bind(projection.folded_through_seq)
            .bind(projection.folded_rows)
            .bind(projection.max_occurred_at_ms)
            .bind(projection_version)
            .bind(savi_core::event::now_ms())
            .persistent(false)
            .execute(&mut *tx)
            .await?;

            tx.commit().await?;
            Ok(SnapshotSave::Saved)
        }

        async fn settings(
            &self,
            user_id: &str,
        ) -> anyhow::Result<std::collections::BTreeMap<String, SettingRow>>
        {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT key, value, value_type, version, updated_at_ms
                 FROM settings WHERE user_id = $1",
            )
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
            // Group leaves by top-level key, reassemble each into its value.
            let mut groups: std::collections::BTreeMap<String, Vec<Leaf>> =
                std::collections::BTreeMap::new();
            for row in &rows {
                let leaf = row_to_leaf(row);
                groups
                    .entry(top_key_of(&leaf.key).to_string())
                    .or_default()
                    .push(leaf);
            }
            Ok(groups
                .into_iter()
                .map(|(k, leaves)| {
                    let row = setting_row_from_leaves(&k, &leaves, 0, 0);
                    (k, row)
                })
                .collect())
        }

        async fn put_setting(
            &self,
            user_id: &str,
            key: &str,
            value: serde_json::Value,
            updated_at_ms: i64,
        ) -> anyhow::Result<SettingRow> {
            self.deallocate_all().await?;
            let leaves =
                flatten(key, &value).map_err(|e| anyhow::anyhow!(e))?;
            let mut tx = self.pool.begin().await?;
            // Top-key-level LWW: the object's leaves are written atomically, so
            // the whole write applies iff its clock is >= the newest stored
            // leaf.
            let meta = sqlx::query(
                "SELECT COALESCE(MAX(updated_at_ms), 0) AS max_ts,
                        COALESCE(MAX(version), 0) AS max_ver,
                        COUNT(*) AS n
                 FROM settings WHERE user_id = $1 AND (key = $2 OR \
                  starts_with(key, $2 || '.'))",
            )
            .bind(user_id)
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
            let max_ts: i64 = meta.get("max_ts");
            let max_ver: i64 = meta.get("max_ver");
            let n: i64 = meta.get("n");
            let new_version = max_ver + 1;
            if n == 0 || updated_at_ms >= max_ts {
                sqlx::query(
                    "DELETE FROM settings WHERE user_id = $1 AND (key = $2 OR \
                         starts_with(key, $2 || '.'))",
                )
                .bind(user_id)
                .bind(key)
                .execute(&mut *tx)
                .await?;
                for (leaf_key, val, vtype) in &leaves {
                    sqlx::query(
                        "INSERT INTO settings (user_id, key, value, \
                         value_type, version, updated_at_ms)
                         VALUES ($1, $2, $3, $4, $5, $6)",
                    )
                    .bind(user_id)
                    .bind(leaf_key)
                    .bind(val)
                    .bind(*vtype)
                    .bind(new_version)
                    .bind(updated_at_ms)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            // Read back the winning state under `key` and reassemble it.
            let rows = sqlx::query(
                "SELECT key, value, value_type, version, updated_at_ms FROM \
                 settings
                 WHERE user_id = $1 AND (key = $2 OR starts_with(key, $2 || \
                  '.'))",
            )
            .bind(user_id)
            .bind(key)
            .fetch_all(&mut *tx)
            .await?;
            tx.commit().await?;
            let current: Vec<Leaf> = rows.iter().map(row_to_leaf).collect();
            Ok(setting_row_from_leaves(
                key,
                &current,
                new_version,
                updated_at_ms,
            ))
        }

        async fn recall(
            &self,
            user: &str,
            key: &str,
            slot: i16,
            record: Option<&str>,
        ) -> anyhow::Result<Vec<String>> {
            self.deallocate_all().await?;
            if let Some(value) = record {
                sqlx::query(
                    "INSERT INTO episode_recall
                    (user_id,version_key,slot,record) VALUES ($1,$2,$3,$4)
                    ON CONFLICT DO NOTHING",
                )
                .bind(user)
                .bind(key)
                .bind(slot)
                .bind(value)
                .execute(&self.pool)
                .await?;
            }
            Ok(sqlx::query_scalar::<_, String>(
                "SELECT record FROM episode_recall WHERE user_id = $1
                 AND version_key = $2 ORDER BY slot",
            )
            .bind(user)
            .bind(key)
            .fetch_all(&self.pool)
            .await?)
        }

        async fn playback_position(
            &self,
            user_id: &str,
            episode_key: &str,
        ) -> anyhow::Result<Option<PlaybackPositionRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT position_ms, duration_ms, updated_at_ms
                 FROM playback_positions WHERE user_id = $1 AND episode_key = \
                  $2",
            )
            .bind(user_id)
            .bind(episode_key)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(playback_position_row))
        }

        async fn put_playback_position(
            &self,
            user_id: &str,
            episode_key: &str,
            row: PlaybackPositionRow,
        ) -> anyhow::Result<PlaybackPositionRow> {
            self.deallocate_all().await?;
            // One statement: the WHERE on the conflict branch IS the LWW rule,
            // so two devices racing can't interleave a read and a write.
            sqlx::query(
                "INSERT INTO playback_positions
                     (user_id, episode_key, position_ms, duration_ms, \
                      updated_at_ms)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (user_id, episode_key) DO UPDATE SET
                     position_ms = EXCLUDED.position_ms,
                     duration_ms = EXCLUDED.duration_ms,
                     updated_at_ms = EXCLUDED.updated_at_ms
                 WHERE playback_positions.updated_at_ms <= \
                  EXCLUDED.updated_at_ms",
            )
            .bind(user_id)
            .bind(episode_key)
            .bind(row.position_ms)
            .bind(row.duration_ms)
            .bind(row.updated_at_ms)
            .execute(&self.pool)
            .await?;
            let winner = sqlx::query(
                "SELECT position_ms, duration_ms, updated_at_ms
                 FROM playback_positions WHERE user_id = $1 AND episode_key = \
                  $2",
            )
            .bind(user_id)
            .bind(episode_key)
            .fetch_one(&self.pool)
            .await?;
            Ok(playback_position_row(&winner))
        }

        async fn drive_token_get(
            &self,
            user_id: &str,
        ) -> anyhow::Result<Option<DriveTokenRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT refresh_token_enc, google_email, confirmed, scope, \
                 created_at_ms, updated_at_ms
                 FROM drive_tokens WHERE user_id = $1",
            )
            .bind(user_id)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(drive_token_row))
        }

        async fn drive_token_put(
            &self,
            user_id: &str,
            refresh_token_enc: Vec<u8>,
            google_email: Option<String>,
            scope: &str,
            now_ms: i64,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            sqlx::query(
                "INSERT INTO drive_tokens
                   (user_id, refresh_token_enc, google_email, confirmed, \
                    scope, created_at_ms, updated_at_ms)
                 VALUES ($1, $2, $3, FALSE, $4, $5, $5)
                 ON CONFLICT (user_id) DO UPDATE
                   SET refresh_token_enc = EXCLUDED.refresh_token_enc,
                       google_email = EXCLUDED.google_email,
                       confirmed = FALSE,
                       scope = EXCLUDED.scope,
                       updated_at_ms = EXCLUDED.updated_at_ms",
            )
            .bind(user_id)
            .bind(&refresh_token_enc)
            .bind(&google_email)
            .bind(scope)
            .bind(now_ms)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        async fn drive_token_confirm(
            &self,
            user_id: &str,
        ) -> anyhow::Result<Option<DriveTokenRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "UPDATE drive_tokens SET confirmed = TRUE WHERE user_id = $1
                 RETURNING refresh_token_enc, google_email, confirmed, scope, \
                  created_at_ms, updated_at_ms",
            )
            .bind(user_id)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(drive_token_row))
        }

        async fn drive_token_delete(
            &self,
            user_id: &str,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            sqlx::query("DELETE FROM drive_tokens WHERE user_id = $1")
                .bind(user_id)
                .execute(&self.pool)
                .await?;
            Ok(())
        }

        async fn oauth_state_put(
            &self,
            state: &str,
            user_id: &str,
            pkce_verifier: &str,
            now_ms: i64,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            sqlx::query(
                "DELETE FROM drive_oauth_states WHERE created_at_ms < $1",
            )
            .bind(now_ms - OAUTH_STATE_TTL_MS)
            .execute(&self.pool)
            .await?;
            sqlx::query(
                "INSERT INTO drive_oauth_states (state, user_id, \
                 pkce_verifier, created_at_ms)
                 VALUES ($1, $2, $3, $4)",
            )
            .bind(state)
            .bind(user_id)
            .bind(pkce_verifier)
            .bind(now_ms)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        async fn oauth_state_take(
            &self,
            state: &str,
        ) -> anyhow::Result<Option<OauthStateRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "DELETE FROM drive_oauth_states WHERE state = $1
                 RETURNING user_id, pkce_verifier, created_at_ms",
            )
            .bind(state)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.map(|row| OauthStateRow {
                user_id: row.get("user_id"),
                pkce_verifier: row.get("pkce_verifier"),
                created_at_ms: row.get("created_at_ms"),
            }))
        }

        async fn poster_get(
            &self,
            show_key: &str,
        ) -> anyhow::Result<Option<PosterRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT show_key, title, year, poster_path, backdrop_path, \
                 tmdb_id, tmdb_kind,
                        miss, fetched_at_ms
                 FROM show_posters WHERE show_key = $1",
            )
            .bind(show_key)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.map(|r| PosterRow {
                show_key: r.get("show_key"),
                title: r.get("title"),
                year: r.get("year"),
                poster_path: r.get("poster_path"),
                backdrop_path: r.get("backdrop_path"),
                tmdb_id: r.get("tmdb_id"),
                tmdb_kind: r.get("tmdb_kind"),
                miss: r.get("miss"),
                fetched_at_ms: r.get("fetched_at_ms"),
            }))
        }

        async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            // Upsert: a refresh after the TTL replaces the row in place rather
            // than accumulating one per lookup.
            sqlx::query(
                "INSERT INTO show_posters
                   (show_key, title, year, poster_path, backdrop_path, \
                    tmdb_id, tmdb_kind, miss, fetched_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                 ON CONFLICT (show_key) DO UPDATE SET
                   title = EXCLUDED.title, year = EXCLUDED.year,
                   poster_path = EXCLUDED.poster_path, backdrop_path = \
                    EXCLUDED.backdrop_path,
                   tmdb_id = EXCLUDED.tmdb_id, tmdb_kind = EXCLUDED.tmdb_kind,
                   miss = EXCLUDED.miss,
                   fetched_at_ms = EXCLUDED.fetched_at_ms",
            )
            .bind(&row.show_key)
            .bind(&row.title)
            .bind(row.year)
            .bind(&row.poster_path)
            .bind(&row.backdrop_path)
            .bind(row.tmdb_id)
            .bind(&row.tmdb_kind)
            .bind(row.miss)
            .bind(row.fetched_at_ms)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        async fn api_keys(
            &self,
            user_id: &str,
            provider: Option<&str>,
        ) -> anyhow::Result<Vec<ApiKeyRow>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT id, provider, key_value, label, exhausted_until_ms, \
                 created_at_ms, sealed, model
                 FROM api_keys
                 WHERE user_id = $1 AND ($2::text IS NULL OR provider = $2)
                 ORDER BY created_at_ms ASC, id ASC",
            )
            .bind(user_id)
            .bind(provider)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows.iter().map(row_to_api_key).collect())
        }

        async fn api_key_put(
            &self,
            user_id: &str,
            row: ApiKeyRow,
            caps: KeyCaps,
        ) -> anyhow::Result<bool> {
            self.deallocate_all().await?;
            // A per-user transaction lock, held to COMMIT, around the count
            // and the insert. Under READ COMMITTED a bare `INSERT … WHERE
            // (SELECT count(*)) < n` lets concurrent inserts each count the
            // others' rows as absent, and an in-process mutex would not cover
            // a second Cloud Run instance. The lock is keyed by user, so two
            // users never wait on each other.
            let mut tx = self.pool.begin().await?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            )
            .bind(format!("api_keys:{user_id}"))
            .execute(&mut *tx)
            .await?;
            let (total, same): (i64, i64) = sqlx::query_as(
                "SELECT count(*), count(*) FILTER (WHERE provider = $2)
                 FROM api_keys WHERE user_id = $1",
            )
            .bind(user_id)
            .bind(&row.provider)
            .fetch_one(&mut *tx)
            .await?;
            let over = |n: i64, cap: usize| {
                usize::try_from(n).map_or(true, |n| n >= cap)
            };
            if over(same, caps.per_provider) || over(total, caps.total) {
                tx.rollback().await?;
                return Ok(false);
            }
            sqlx::query(
                "INSERT INTO api_keys
                   (id, user_id, provider, key_value, label, \
                    exhausted_until_ms, created_at_ms, sealed, model)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            )
            .bind(&row.id)
            .bind(user_id)
            .bind(&row.provider)
            .bind(&row.key_value)
            .bind(&row.label)
            .bind(row.exhausted_until_ms)
            .bind(row.created_at_ms)
            .bind(row.sealed)
            .bind(&row.model)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(true)
        }

        async fn chat_session_put(
            &self,
            user_id: &str,
            row: ChatSessionRow,
        ) -> anyhow::Result<ChatWrite<()>> {
            self.deallocate_all().await?;
            // Upsert: a scene is saved repeatedly as it is played, so every
            // save after the first would otherwise collide on the primary key.
            // The `WHERE` makes it refuse a tombstone in the same statement
            // that would otherwise overwrite it: no rows affected = deleted.
            let res = sqlx::query(
                "INSERT INTO chat_sessions
                   (id, user_id, lang, title, goal, target_lemmas, \
                    covered_lemmas,
                    turn_count, outcome, object_key, part_count, started_at_ms,
                    ended_at_ms, updated_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                 ON CONFLICT (user_id, id) DO UPDATE SET
                   title = EXCLUDED.title,
                   goal = EXCLUDED.goal,
                   target_lemmas = EXCLUDED.target_lemmas,
                   covered_lemmas = EXCLUDED.covered_lemmas,
                   turn_count = EXCLUDED.turn_count,
                   outcome = EXCLUDED.outcome,
                   -- Where the head is NOW. A row saved before the head
                   -- moved to `head.json` kept pointing at its old object
                   -- after a re-save; reads and deletes no longer trust the
                   -- column, but it should not lie either.
                   object_key = EXCLUDED.object_key,
                   -- Never DOWN. Re-planning a scene rewrites the head and
                   -- calls this again; taking the incoming value would strand
                   -- every turn already appended, unreadable and undeletable.
                   part_count = GREATEST(chat_sessions.part_count, \
                    EXCLUDED.part_count),
                   ended_at_ms = EXCLUDED.ended_at_ms,
                   updated_at_ms = EXCLUDED.updated_at_ms
                 WHERE chat_sessions.deleted_at_ms IS NULL",
            )
            .bind(&row.id)
            .bind(user_id)
            .bind(&row.lang)
            .bind(&row.title)
            .bind(&row.goal)
            .bind(&row.target_lemmas)
            .bind(&row.covered_lemmas)
            .bind(row.turn_count)
            .bind(&row.outcome)
            .bind(&row.object_key)
            .bind(row.part_count)
            .bind(row.started_at_ms)
            .bind(row.ended_at_ms)
            .bind(row.updated_at_ms)
            .execute(&self.pool)
            .await?;
            Ok(if res.rows_affected() > 0 {
                ChatWrite::Done(())
            } else {
                ChatWrite::Deleted
            })
        }

        async fn chat_session_append(
            &self,
            user_id: &str,
            id: &str,
            turn: ChatTurnUpdate,
        ) -> anyhow::Result<ChatWrite<ChatSessionRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "UPDATE chat_sessions SET
                   covered_lemmas = $3,
                   turn_count = $4,
                   outcome = $5,
                   part_count = GREATEST(part_count, $6),
                   ended_at_ms = $7,
                   updated_at_ms = $8
                 WHERE user_id = $1 AND id = $2 AND deleted_at_ms IS NULL
                 RETURNING id, lang, title, goal, target_lemmas, \
                   covered_lemmas, turn_count, outcome, object_key, \
                   part_count, started_at_ms, ended_at_ms, updated_at_ms, \
                   deleted_at_ms",
            )
            .bind(user_id)
            .bind(id)
            .bind(&turn.covered_lemmas)
            .bind(turn.turn_count)
            .bind(&turn.outcome)
            .bind(turn.part_count)
            .bind(turn.ended_at_ms)
            .bind(turn.updated_at_ms)
            .fetch_optional(&self.pool)
            .await?;
            if let Some(row) = row {
                return Ok(ChatWrite::Done(row_to_chat_session(&row)));
            }
            // Refused: a tombstone or no row at all. On a tombstone the part
            // is still COUNTED, so a retried DELETE can remove it should the
            // caller's own cleanup of the object fail.
            let tomb = sqlx::query(
                "UPDATE chat_sessions SET part_count = GREATEST(part_count, $3)
                 WHERE user_id = $1 AND id = $2 AND deleted_at_ms IS NOT NULL
                 RETURNING id",
            )
            .bind(user_id)
            .bind(id)
            .bind(turn.part_count)
            .fetch_optional(&self.pool)
            .await?;
            Ok(if tomb.is_some() {
                ChatWrite::Deleted
            } else {
                ChatWrite::Missing
            })
        }

        async fn chat_sessions(
            &self,
            user_id: &str,
            lang: Option<&str>,
        ) -> anyhow::Result<Vec<ChatSessionRow>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT id, lang, title, goal, target_lemmas, covered_lemmas, \
                 turn_count,
                        outcome, object_key, part_count, started_at_ms, \
                         ended_at_ms, updated_at_ms, deleted_at_ms
                 FROM chat_sessions
                 WHERE user_id = $1 AND deleted_at_ms IS NULL
                   AND ($2::text IS NULL OR lang = $2)
                 ORDER BY started_at_ms DESC, id ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            Ok(rows.iter().map(row_to_chat_session).collect())
        }

        async fn chat_session(
            &self,
            user_id: &str,
            id: &str,
        ) -> anyhow::Result<Option<ChatSessionRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT id, lang, title, goal, target_lemmas, covered_lemmas, \
                 turn_count,
                        outcome, object_key, part_count, started_at_ms, \
                         ended_at_ms, updated_at_ms, deleted_at_ms
                 FROM chat_sessions WHERE user_id = $1 AND id = $2",
            )
            .bind(user_id)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(row_to_chat_session))
        }

        async fn chat_session_tombstone(
            &self,
            user_id: &str,
            id: &str,
            at_ms: i64,
        ) -> anyhow::Result<Option<ChatSessionRow>> {
            self.deallocate_all().await?;
            // One statement, so a writer's conditional write is ordered
            // entirely before or entirely after it — and RETURNING reads the
            // `part_count` as of the stamp, which is every part a write that
            // won the race managed to count.
            let row = sqlx::query(
                "UPDATE chat_sessions SET
                   deleted_at_ms = COALESCE(deleted_at_ms, $3),
                   title = '', goal = '',
                   target_lemmas = '', covered_lemmas = ''
                 WHERE user_id = $1 AND id = $2
                 RETURNING id, lang, title, goal, target_lemmas, \
                   covered_lemmas, turn_count, outcome, object_key, \
                   part_count, started_at_ms, ended_at_ms, updated_at_ms, \
                   deleted_at_ms",
            )
            .bind(user_id)
            .bind(id)
            .bind(at_ms)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(row_to_chat_session))
        }

        async fn api_key_delete(
            &self,
            user_id: &str,
            id: &str,
        ) -> anyhow::Result<bool> {
            self.deallocate_all().await?;
            let res = sqlx::query(
                "DELETE FROM api_keys WHERE user_id = $1 AND id = $2",
            )
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
            Ok(res.rows_affected() > 0)
        }

        async fn api_key_mark_exhausted(
            &self,
            user_id: &str,
            id: &str,
            until_ms: i64,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            sqlx::query(
                "UPDATE api_keys SET exhausted_until_ms = $3 WHERE user_id = \
                 $1 \
                     AND id = $2",
            )
            .bind(user_id)
            .bind(id)
            .bind(until_ms)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        async fn subtitle_upload_put(
            &self,
            user_id: &str,
            row: SubtitleUploadRow,
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            sqlx::query(
                "INSERT INTO subtitle_uploads
                   (user_id, lang, tmdb_id, season_number, episode_number,
                    file_name, content, created_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                 ON CONFLICT (user_id, lang, tmdb_id, season_number, \
                  episode_number)
                 DO UPDATE SET file_name = EXCLUDED.file_name,
                               content = EXCLUDED.content,
                               created_at_ms = EXCLUDED.created_at_ms",
            )
            .bind(user_id)
            .bind(&row.lang)
            .bind(row.tmdb_id)
            .bind(row.season_number)
            .bind(row.episode_number)
            .bind(&row.file_name)
            .bind(&row.content)
            .bind(row.created_at_ms)
            .execute(&self.pool)
            .await?;
            Ok(())
        }

        async fn subtitle_upload_get(
            &self,
            user_id: &str,
            lang: &str,
            tmdb_id: i64,
            season_number: i32,
            episode_number: i32,
        ) -> anyhow::Result<Option<SubtitleUploadRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT lang, tmdb_id, season_number, episode_number,
                        file_name, content, created_at_ms
                 FROM subtitle_uploads
                 WHERE user_id = $1 AND lang = $2 AND tmdb_id = $3
                   AND season_number = $4 AND episode_number = $5",
            )
            .bind(user_id)
            .bind(lang)
            .bind(tmdb_id)
            .bind(season_number)
            .bind(episode_number)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.map(|r| SubtitleUploadRow {
                lang: r.get("lang"),
                tmdb_id: r.get("tmdb_id"),
                season_number: r.get("season_number"),
                episode_number: r.get("episode_number"),
                file_name: r.get("file_name"),
                content: r.get("content"),
                created_at_ms: r.get("created_at_ms"),
            }))
        }

        async fn simulation_put(
            &self,
            user_id: &str,
            row: ShowSimulationRow,
            genres: &[String],
            gains: &[SimGainRow],
        ) -> anyhow::Result<()> {
            self.deallocate_all().await?;
            let mut tx = self.pool.begin().await?;
            // REPLACE on the unique tuple: children go with the old row via
            // ON DELETE CASCADE, then everything new lands atomically.
            // watch_glossed is part of the identity (migration 0010), and
            // media_type joins it in 0020 so a film and a series sharing a
            // tmdb_id never collide. season_number is compared through
            // COALESCE(-1) — same as the backing index — so two films (both
            // NULL) still replace one another the way two runs of a season do.
            sqlx::query(
                "DELETE FROM show_simulations
                 WHERE user_id = $1 AND lang = $2 AND tmdb_id = $3 AND \
                  media_type = $4
                   AND COALESCE(season_number, -1) = COALESCE($5::int, -1)
                   AND watch_glossed = $6",
            )
            .bind(user_id)
            .bind(&row.lang)
            .bind(row.tmdb_id)
            .bind(&row.media_type)
            .bind(row.season_number)
            .bind(row.watch_glossed)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "INSERT INTO show_simulations
                   (id, user_id, lang, tmdb_id, media_type, season_number,
                    title, poster_url, rating, episode_count,
                    total_runtime_minutes, known_ratio, gain_per_hour,
                    gained_count, seeded_count, words_per_minute,
                    speaking_ms, token_count, reviews_per_day,
                    view_minutes_per_day, watch_glossed, sim_days,
                    created_at_ms)
                 VALUES ($1,
                     $2,
                     $3,
                     $4,
                     $5,
                     $6,
                     $7,
                     $8,
                     $9,
                     $10,
                     $11,
                     $12,
                     $13,
                     $14,
                     $15,
                     $16,
                     $17,
                     $18,
                     $19,
                     $20,
                     $21,
                     $22,
                     $23)",
            )
            .bind(&row.id)
            .bind(user_id)
            .bind(&row.lang)
            .bind(row.tmdb_id)
            .bind(&row.media_type)
            .bind(row.season_number)
            .bind(&row.title)
            .bind(&row.poster_url)
            .bind(row.rating)
            .bind(row.episode_count)
            .bind(row.total_runtime_minutes)
            .bind(row.known_ratio)
            .bind(row.gain_per_hour)
            .bind(row.gained_count)
            .bind(row.seeded_count)
            .bind(row.words_per_minute)
            .bind(row.speaking_ms)
            .bind(row.token_count)
            .bind(row.reviews_per_day)
            .bind(row.view_minutes_per_day)
            .bind(row.watch_glossed)
            .bind(row.sim_days)
            .bind(row.created_at_ms)
            .execute(&mut *tx)
            .await?;
            // Children land as ONE statement each via UNNEST, not row-by-row.
            // A season can gain a thousand-plus lemmas, and with the pooler
            // workaround disabling the statement cache every statement costs a
            // full network round trip — per-row inserts turned one simulate
            // call into minutes of transaction (field-reported as a hang, then
            // a 500 when the transaction died).
            if !genres.is_empty() {
                sqlx::query(
                    "INSERT INTO show_simulation_genres (simulation_id, genre)
                     SELECT $1, g FROM UNNEST($2::text[]) AS t(g)
                     ON CONFLICT DO NOTHING",
                )
                .bind(&row.id)
                .bind(genres)
                .execute(&mut *tx)
                .await?;
            }
            if !gains.is_empty() {
                let lemmas: Vec<&str> =
                    gains.iter().map(|g| g.lemma.as_str()).collect();
                let stabilities: Vec<f64> =
                    gains.iter().map(|g| g.end_stability_days).collect();
                let bands: Vec<Option<i32>> =
                    gains.iter().map(|g| g.band).collect();
                let supersenses: Vec<Option<&str>> =
                    gains.iter().map(|g| g.supersense.as_deref()).collect();
                sqlx::query(
                    "INSERT INTO show_simulation_gains
                       (simulation_id, lemma, end_stability_days, band, \
                        supersense)
                     SELECT $1, t.lemma, t.stability, t.band, t.supersense
                     FROM UNNEST($2::text[], $3::double precision[], \
                      $4::int[], $5::text[])
                       AS t(lemma, stability, band, supersense)
                     ON CONFLICT DO NOTHING",
                )
                .bind(&row.id)
                .bind(&lemmas)
                .bind(&stabilities)
                .bind(&bands)
                .bind(&supersenses)
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
            Ok(())
        }

        async fn simulations(
            &self,
            user_id: &str,
            lang: &str,
        ) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(&format!(
                "SELECT {SIM_COLUMNS} FROM show_simulations
                 WHERE user_id = $1 AND lang = $2
                 ORDER BY created_at_ms DESC, id ASC"
            ))
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let sims: Vec<ShowSimulationRow> =
                rows.iter().map(row_to_simulation).collect();
            let ids: Vec<String> = sims.iter().map(|s| s.id.clone()).collect();
            let genre_rows = sqlx::query(
                "SELECT simulation_id, genre FROM show_simulation_genres
                 WHERE simulation_id = ANY($1) ORDER BY genre ASC",
            )
            .bind(&ids)
            .fetch_all(&self.pool)
            .await?;
            let mut by_id: HashMap<String, Vec<String>> = HashMap::new();
            for r in &genre_rows {
                by_id
                    .entry(r.get::<String, _>("simulation_id"))
                    .or_default()
                    .push(r.get("genre"));
            }
            Ok(sims
                .into_iter()
                .map(|s| {
                    let genres = by_id.remove(&s.id).unwrap_or_default();
                    (s, genres)
                })
                .collect())
        }

        async fn simulation_get(
            &self,
            user_id: &str,
            id: &str,
        ) -> anyhow::Result<
            Option<(ShowSimulationRow, Vec<String>, Vec<SimGainRow>)>,
        > {
            self.deallocate_all().await?;
            let row = sqlx::query(&format!(
                "SELECT {SIM_COLUMNS} FROM show_simulations WHERE user_id = $1 \
                     AND id = $2"
            ))
            .bind(user_id)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
            let Some(row) = row else { return Ok(None) };
            let sim = row_to_simulation(&row);
            let genres: Vec<String> = sqlx::query(
                "SELECT genre FROM show_simulation_genres WHERE simulation_id \
                 = \
                     $1 ORDER BY genre ASC",
            )
            .bind(id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| r.get("genre"))
            .collect();
            let gains: Vec<SimGainRow> = sqlx::query(
                "SELECT lemma, end_stability_days, band, supersense
                 FROM show_simulation_gains WHERE simulation_id = $1 ORDER BY \
                  lemma ASC",
            )
            .bind(id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| SimGainRow {
                lemma: r.get("lemma"),
                end_stability_days: r.get("end_stability_days"),
                band: r.get("band"),
                supersense: r.get("supersense"),
            })
            .collect();
            Ok(Some((sim, genres, gains)))
        }

        async fn simulation_delete(
            &self,
            user_id: &str,
            id: &str,
        ) -> anyhow::Result<bool> {
            self.deallocate_all().await?;
            let res = sqlx::query(
                "DELETE FROM show_simulations WHERE user_id = $1 AND id = $2",
            )
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
            Ok(res.rows_affected() > 0)
        }
    }

    /// The `show_simulations` column list, shared by the list and get reads so
    /// the two can't drift.
    const SIM_COLUMNS: &str = "id, lang, tmdb_id, media_type, season_number, \
     title, poster_url, \
         rating, episode_count, total_runtime_minutes, known_ratio, \
          gain_per_hour, gained_count, \
         seeded_count, words_per_minute, speaking_ms, token_count, \
          reviews_per_day, \
         view_minutes_per_day, watch_glossed, sim_days, created_at_ms";

    fn row_to_simulation(row: &PgRow) -> ShowSimulationRow {
        ShowSimulationRow {
            id: row.get("id"),
            lang: row.get("lang"),
            tmdb_id: row.get("tmdb_id"),
            media_type: row.get("media_type"),
            season_number: row.get("season_number"),
            title: row.get("title"),
            poster_url: row.get("poster_url"),
            rating: row.get("rating"),
            episode_count: row.get("episode_count"),
            total_runtime_minutes: row.get("total_runtime_minutes"),
            known_ratio: row.get("known_ratio"),
            gain_per_hour: row.get("gain_per_hour"),
            gained_count: row.get("gained_count"),
            seeded_count: row.get("seeded_count"),
            words_per_minute: row.get("words_per_minute"),
            speaking_ms: row.get("speaking_ms"),
            token_count: row.get("token_count"),
            reviews_per_day: row.get("reviews_per_day"),
            view_minutes_per_day: row.get("view_minutes_per_day"),
            watch_glossed: row.get("watch_glossed"),
            sim_days: row.get("sim_days"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_chat_session(row: &PgRow) -> ChatSessionRow {
        ChatSessionRow {
            id: row.get("id"),
            lang: row.get("lang"),
            title: row.get("title"),
            goal: row.get("goal"),
            target_lemmas: row.get("target_lemmas"),
            covered_lemmas: row.get("covered_lemmas"),
            turn_count: row.get("turn_count"),
            outcome: row.get("outcome"),
            object_key: row.get("object_key"),
            part_count: row.get("part_count"),
            started_at_ms: row.get("started_at_ms"),
            ended_at_ms: row.get("ended_at_ms"),
            updated_at_ms: row.get("updated_at_ms"),
            deleted_at_ms: row.get("deleted_at_ms"),
        }
    }

    fn row_to_api_key(row: &PgRow) -> ApiKeyRow {
        ApiKeyRow {
            id: row.get("id"),
            provider: row.get("provider"),
            key_value: row.get("key_value"),
            label: row.get("label"),
            exhausted_until_ms: row.get("exhausted_until_ms"),
            created_at_ms: row.get("created_at_ms"),
            sealed: row.get("sealed"),
            model: row.get("model"),
        }
    }

    /// Decode a `settings` leaf row (`key, value, value_type, version,
    /// updated_at_ms`).
    fn row_to_leaf(row: &PgRow) -> Leaf {
        Leaf {
            key: row.get("key"),
            value: row.get("value"),
            value_type: row.get("value_type"),
            version: row.get("version"),
            updated_at_ms: row.get("updated_at_ms"),
        }
    }

    fn playback_position_row(row: &PgRow) -> PlaybackPositionRow {
        PlaybackPositionRow {
            position_ms: row.get("position_ms"),
            duration_ms: row.get("duration_ms"),
            updated_at_ms: row.get("updated_at_ms"),
        }
    }

    #[tokio::test]
    async fn postgres_bootstraps_the_migration_ledger_under_lock() {
        use sqlx::Connection;
        use std::time::Duration;

        let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
            return;
        };
        let mut isolated = url::Url::parse(&url).unwrap();
        assert_eq!(isolated.host_str(), Some("127.0.0.1"));
        assert_eq!(isolated.path(), "/savi_feature_test");
        assert!(isolated.query().is_none());

        let schema = format!("migration_{}", uuid::Uuid::new_v4().simple());
        let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
        sqlx::raw_sql(&format!("CREATE SCHEMA {schema}"))
            .execute(&mut db)
            .await
            .unwrap();
        isolated
            .query_pairs_mut()
            .append_pair("options[search_path]", &schema);

        let mut observer =
            sqlx::postgres::PgConnection::connect(&url).await.unwrap();
        let mut blocker = db.begin().await.unwrap();
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(0x5A56_4D49_4752_0001_i64)
            .execute(&mut *blocker)
            .await
            .unwrap();

        let first =
            PgStore::connect_for_tests(isolated.as_str()).await.unwrap();
        let second =
            PgStore::connect_for_tests(isolated.as_str()).await.unwrap();
        let mut pids = Vec::new();
        for store in [&first, &second] {
            let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
                .fetch_one(&store.pool)
                .await
                .unwrap();
            pids.push(pid);
        }
        let migrate = |store: PgStore| async move { store.migrate().await };
        let one = tokio::spawn(migrate(first));
        let two = tokio::spawn(migrate(second));
        let waited = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let waiters: i64 = sqlx::query_scalar(
                    "SELECT count(*) FROM pg_stat_activity
                     WHERE pid=ANY($1) AND state='idle'
                     AND backend_xmin IS NULL
                     AND query LIKE 'SELECT pg_try_advisory_lock%'",
                )
                .persistent(false)
                .bind(&pids)
                .fetch_one(&mut observer)
                .await
                .unwrap();
                if waiters == 2 || one.is_finished() || two.is_finished() {
                    return waiters == 2;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or(false);
        let ledger = format!("{schema}.schema_migrations");
        let early: Option<String> =
            sqlx::query_scalar("SELECT to_regclass($1)::text")
                .bind(&ledger)
                .fetch_one(&mut *blocker)
                .await
                .unwrap();
        blocker.rollback().await.unwrap();

        tokio::time::timeout(Duration::from_secs(60), async {
            one.await.unwrap().unwrap();
            two.await.unwrap().unwrap();
        })
        .await
        .expect("concurrent migrations did not finish");
        let count_sql = format!("SELECT count(*) FROM {ledger}");
        let applied: i64 = sqlx::query_scalar(&count_sql)
            .fetch_one(&mut db)
            .await
            .unwrap();
        sqlx::raw_sql(&format!("DROP SCHEMA {schema} CASCADE"))
            .execute(&mut db)
            .await
            .unwrap();
        assert!(waited, "both migrations should wait for the same lock");
        assert!(
            early.is_none(),
            "the ledger appeared before taking the lock"
        );
        assert_eq!(applied, super::MIGRATIONS.len() as i64);
    }

    #[tokio::test]
    #[ignore = "requires explicit isolated PostgreSQL"]
    async fn snapshot_transactions_tolerate_existing_pooler_statement_names() {
        let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL")
            .expect("isolated database required");
        assert!(url == "postgres://savi_egress@127.0.0.1:55441/postgres");
        let store = PgStore::connect_for_tests(&url).await.unwrap();
        store.migrate().await.unwrap();
        // Reproduce a pooled backend carrying statements from another client.
        // raw_sql uses the simple protocol and does not advance SQLx's IDs.
        let mut conn = store.pool.acquire().await.unwrap();
        sqlx::raw_sql("DEALLOCATE ALL")
            .execute(&mut *conn)
            .await
            .unwrap();
        let names = (1..=4096)
            .map(|id| format!("PREPARE sqlx_s_{id} AS SELECT 1;"))
            .collect::<String>();
        sqlx::raw_sql(&names).execute(&mut *conn).await.unwrap();
        drop(conn);
        let user = uuid::Uuid::new_v4().to_string();
        let version = crate::lemma_state::PROJECTION_VERSION;
        assert!(store
            .lemma_state_load(&user, "ja", version)
            .await
            .unwrap()
            .is_none());
        let snapshot = PersistedProjection {
            rows: vec![],
            folded_rows: 0,
            folded_through_seq: i64::MIN,
            max_occurred_at_ms: i64::MIN,
        };
        assert_eq!(
            store
                .lemma_state_save(&user, "ja", &snapshot, version)
                .await
                .unwrap(),
            SnapshotSave::Saved
        );
        assert!(store
            .lemma_state_load(&user, "ja", version)
            .await
            .unwrap()
            .is_some());
        assert_eq!(
            store
                .streams_since(&user, "ja", i64::MIN)
                .await
                .unwrap()
                .total_rows,
            0
        );
        assert!(store
            .watch_review_untimed_candidates(&user, "ja", "fixture")
            .await
            .unwrap()
            .is_empty());
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM pg_prepared_statements")
                .persistent(false)
                .fetch_one(&store.pool)
                .await
                .unwrap();
        assert_eq!(
            count, 4096,
            "snapshot and Watch Review must preserve named statements"
        );
    }

    #[tokio::test]
    #[ignore = "requires explicit isolated PostgreSQL"]
    async fn reading_tolerates_existing_pooler_statement_names() {
        let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL")
            .expect("isolated database required");
        let parsed = url::Url::parse(&url).unwrap();
        assert_eq!(parsed.host_str(), Some("127.0.0.1"));
        assert_eq!(parsed.path(), "/postgres");
        assert!(parsed.query().is_none());
        assert!(matches!(
            (parsed.username(), parsed.password(), parsed.port()),
            ("savi_egress", None, Some(55441))
                | ("postgres", Some("test"), Some(_))
        ));
        let store = PgStore::connect_for_tests(&url).await.unwrap();
        store.migrate().await.unwrap();
        let mut conn = store.pool.acquire().await.unwrap();
        sqlx::raw_sql("DEALLOCATE ALL")
            .execute(&mut *conn)
            .await
            .unwrap();
        let names = (1..=4096)
            .map(|id| format!("PREPARE sqlx_s_{id} AS SELECT 1;"))
            .collect::<String>();
        sqlx::raw_sql(&names).execute(&mut *conn).await.unwrap();
        drop(conn);
        let user = uuid::Uuid::new_v4().to_string();
        let id = uuid::Uuid::new_v4().to_string();
        let record: crate::reading::Record =
            serde_json::from_value(serde_json::json!({
                "document": {"id": id,
                     "title":"Fixture",
                     "author":"Test",
                     "lang":"ja",
                    "sentences":[{"text":"猫。","startMs":0,"endMs":1500}]},
                "progress":{}, "version":1, "updatedAtMs":1
            }))
            .unwrap();
        assert!(store.reading_list(&user).await.unwrap().is_empty());
        assert!(store.reading_get(&user, &id).await.unwrap().is_none());
        assert!(store.reading_create(&user, record.clone()).await.unwrap().1);
        assert!(!store.reading_create(&user, record).await.unwrap().1);
        let progress = crate::reading::Progress {
            audio_ms: 500,
            ..Default::default()
        };
        assert_eq!(
            store
                .reading_update(&user, &id, 1, progress)
                .await
                .unwrap()
                .unwrap()
                .version,
            2
        );
        assert_eq!(store.reading_list(&user).await.unwrap().len(), 1);
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM pg_prepared_statements")
                .persistent(false)
                .fetch_one(&store.pool)
                .await
                .unwrap();
        assert_eq!(
            count, 4096,
            "Reading must not create or clear pooler statements"
        );
    }

    fn drive_token_row(row: &PgRow) -> DriveTokenRow {
        DriveTokenRow {
            refresh_token_enc: row.get("refresh_token_enc"),
            google_email: row.get("google_email"),
            confirmed: row.get("confirmed"),
            scope: row.get("scope"),
            created_at_ms: row.get("created_at_ms"),
            updated_at_ms: row.get("updated_at_ms"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `cargo run -p savi-cloud` must keep meaning "run the server".
    ///
    /// SV-23 added a second binary (`train-weights`) and, without
    /// `default-run`, cargo refuses to guess — which broke
    /// `scripts/dev-local.sh` and every documented `cargo run -p savi-cloud`
    /// invocation. Nothing in the build catches that: the crate compiles fine
    /// and only fails at run time, in a script.
    #[test]
    fn cargo_run_has_an_unambiguous_default_binary() {
        let manifest = include_str!("../Cargo.toml");
        let bins = manifest.matches("[[bin]]").count();
        if bins > 0 || manifest.contains("default-run") {
            assert!(
                manifest.contains(r#"default-run = "savi-cloud""#),
                "savi-cloud declares extra binaries, so it MUST set \
                 `default-run = \"savi-cloud\"` in [package] — otherwise \
                 `cargo run -p savi-cloud` becomes ambiguous and dev-local.sh \
                 fails at run time with no compile error to warn you"
            );
        }
    }

    #[test]
    fn all_migration_files_are_embedded_in_order() {
        // The deployed container has no migrations/ directory — the SQL is
        // embedded at compile time. A file on disk that never made it into
        // MIGRATIONS therefore just doesn't run, and the omission surfaces only
        // in production, as "relation does not exist" on the first request that
        // touches the new table. Catch it here instead.
        let dir =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
            .expect("migrations directory")
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".sql"))
            .collect();
        on_disk.sort();

        let embedded: Vec<String> =
            MIGRATIONS.iter().map(|(n, _)| n.to_string()).collect();
        assert_eq!(
            embedded, on_disk,
            "MIGRATIONS is out of sync with crates/savi-cloud/migrations/ — \
             add the new file to the MIGRATIONS array in store.rs"
        );

        // Filenames sort in apply order, so the embedded order must match the
        // sorted directory listing exactly (asserted above) — and no entry may
        // be empty, which would silently no-op.
        for (name, sql) in MIGRATIONS {
            assert!(!sql.trim().is_empty(), "migration {name} is empty");
        }
    }

    fn sim_row(
        id: &str,
        lang: &str,
        tmdb_id: i64,
        season: i32,
        created_at_ms: i64,
    ) -> ShowSimulationRow {
        ShowSimulationRow {
            id: id.into(),
            lang: lang.into(),
            tmdb_id,
            media_type: "tv".into(),
            season_number: Some(season),
            title: "Dark".into(),
            poster_url: None,
            rating: Some(8.4),
            episode_count: 10,
            total_runtime_minutes: 510.0,
            known_ratio: 0.83,
            gain_per_hour: 6.2,
            gained_count: 53,
            seeded_count: 210,
            words_per_minute: 131.0,
            speaking_ms: 14_810_000,
            token_count: 42_310,
            reviews_per_day: 20.0,
            view_minutes_per_day: 60.0,
            watch_glossed: true,
            sim_days: 9,
            created_at_ms,
        }
    }

    /// A film simulation (SV-48): no season, `media_type` "movie". Two calls
    /// share `tmdb_id` 550 so they collide on the same identity — the point
    /// of `simulation_put_replaces_the_same_movie` below.
    fn movie_row(id: &str) -> ShowSimulationRow {
        ShowSimulationRow {
            media_type: "movie".into(),
            season_number: None,
            ..sim_row(id, "es", 550, 1, 1000)
        }
    }

    /// A series simulation sharing `tmdb_id` 550 with `movie_row` — exercises
    /// that `media_type` alone (not `tmdb_id`) tells a film and a series apart.
    fn tv_row(id: &str, season: i32) -> ShowSimulationRow {
        sim_row(id, "es", 550, season, 1000)
    }

    fn gain(lemma: &str) -> SimGainRow {
        SimGainRow {
            lemma: lemma.into(),
            end_stability_days: 25.0,
            band: Some(1),
            supersense: Some("noun.food".into()),
        }
    }

    /// Glossed vs unglossed are DIFFERENT simulations of the same season, not
    /// a re-run of one: the two rates describe the user's schedule (fixed
    /// circumstances), while glossing is a free choice that changes how the
    /// learning happens — so both must sit on the watchlist to be compared.
    #[tokio::test]
    async fn glossing_variants_of_one_season_coexist() {
        let store = InMemoryStore::default();
        let glossed = ShowSimulationRow {
            watch_glossed: true,
            ..sim_row("glossed", "es", 70523, 1, 1000)
        };
        let unglossed = ShowSimulationRow {
            watch_glossed: false,
            ..sim_row("unglossed", "es", 70523, 1, 2000)
        };
        store
            .simulation_put("u1", glossed.clone(), &[], &[gain("decir")])
            .await
            .unwrap();
        store
            .simulation_put("u1", unglossed.clone(), &[], &[gain("casa")])
            .await
            .unwrap();

        let sims = store.simulations("u1", "es").await.unwrap();
        assert_eq!(sims.len(), 2, "both glossing variants stay: {sims:?}");
        assert!(store
            .simulation_get("u1", "glossed")
            .await
            .unwrap()
            .is_some());
        assert!(store
            .simulation_get("u1", "unglossed")
            .await
            .unwrap()
            .is_some());

        // Re-running ONE variant replaces only its own row.
        let reglossed = ShowSimulationRow {
            watch_glossed: true,
            ..sim_row("glossed2", "es", 70523, 1, 3000)
        };
        store
            .simulation_put("u1", reglossed, &[], &[])
            .await
            .unwrap();
        let sims = store.simulations("u1", "es").await.unwrap();
        assert_eq!(sims.len(), 2, "still two: {sims:?}");
        assert!(
            store
                .simulation_get("u1", "glossed")
                .await
                .unwrap()
                .is_none(),
            "old glossed gone"
        );
        assert!(
            store
                .simulation_get("u1", "unglossed")
                .await
                .unwrap()
                .is_some(),
            "the unglossed variant is untouched by a glossed re-run"
        );
    }

    #[tokio::test]
    async fn simulation_put_replaces_the_same_show_season() {
        let store = InMemoryStore::default();
        store
            .simulation_put(
                "u1",
                sim_row("s1", "es", 70523, 1, 1000),
                &["Drama".into()],
                &[gain("decir")],
            )
            .await
            .unwrap();
        store
            .simulation_put(
                "u1",
                sim_row("s2", "es", 70523, 1, 2000),
                &["Crime".into()],
                &[],
            )
            .await
            .unwrap();

        let sims = store.simulations("u1", "es").await.unwrap();
        assert_eq!(sims.len(), 1, "re-run replaces, never accumulates");
        assert_eq!(sims[0].0.id, "s2");
        assert_eq!(sims[0].1, vec!["Crime".to_string()]);
        assert!(
            store.simulation_get("u1", "s1").await.unwrap().is_none(),
            "the replaced row (and its children) is gone"
        );

        // A different season of the same show is its own row.
        store
            .simulation_put("u1", sim_row("s3", "es", 70523, 2, 3000), &[], &[])
            .await
            .unwrap();
        assert_eq!(store.simulations("u1", "es").await.unwrap().len(), 2);
    }

    /// SV-48: a film has no season, so two runs of the same movie must still
    /// replace on rerun — the `season_number.unwrap_or(-1)` identity, not a
    /// real season number, is what makes the two collide.
    #[tokio::test]
    async fn simulation_put_replaces_the_same_movie() {
        let store = InMemoryStore::default();
        let first = movie_row("a");
        // same user/lang/tmdb/media_type, no season
        let second = movie_row("b");
        store.simulation_put("u", first, &[], &[]).await.unwrap();
        store.simulation_put("u", second, &[], &[]).await.unwrap();
        let rows = store.simulations("u", "es").await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0.id, "b");
        assert_eq!(rows[0].0.season_number, None);
    }

    /// `media_type` is part of the identity (SV-48): a film and a series can
    /// share a `tmdb_id` without colliding.
    #[tokio::test]
    async fn a_film_and_a_series_with_one_tmdb_id_are_two_rows() {
        let store = InMemoryStore::default();
        store
            .simulation_put("u", movie_row("m"), &[], &[])
            .await
            .unwrap();
        store
            .simulation_put("u", tv_row("t", 1), &[], &[])
            .await
            .unwrap();
        assert_eq!(store.simulations("u", "es").await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn simulations_list_is_newest_first_and_lang_scoped() {
        let store = InMemoryStore::default();
        store
            .simulation_put("u1", sim_row("old", "es", 1, 1, 1000), &[], &[])
            .await
            .unwrap();
        store
            .simulation_put("u1", sim_row("new", "es", 2, 1, 2000), &[], &[])
            .await
            .unwrap();
        store
            .simulation_put("u1", sim_row("ja", "ja", 3, 1, 3000), &[], &[])
            .await
            .unwrap();

        let es = store.simulations("u1", "es").await.unwrap();
        assert_eq!(
            es.iter().map(|(r, _)| r.id.as_str()).collect::<Vec<_>>(),
            vec!["new", "old"]
        );
    }

    #[tokio::test]
    async fn simulation_get_delete_cascade_and_user_isolation() {
        let store = InMemoryStore::default();
        store
            .simulation_put(
                "u1",
                sim_row("s1", "es", 70523, 1, 1000),
                &["Drama".into()],
                &[gain("decir"), gain("casa")],
            )
            .await
            .unwrap();

        let (_, genres, gains) = store
            .simulation_get("u1", "s1")
            .await
            .unwrap()
            .expect("owner sees it");
        assert_eq!(genres, vec!["Drama".to_string()]);
        assert_eq!(gains.len(), 2);
        assert_eq!(gains[0].lemma, "casa", "gains come back lemma-sorted");

        assert!(
            store.simulation_get("u2", "s1").await.unwrap().is_none(),
            "foreign row reads as absent"
        );
        assert!(
            !store.simulation_delete("u2", "s1").await.unwrap(),
            "foreign delete is a no-op"
        );
        assert!(store.simulation_delete("u1", "s1").await.unwrap());
        assert!(store.simulation_get("u1", "s1").await.unwrap().is_none());
        assert!(store.simulations("u1", "es").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn subtitle_upload_replaces_on_identity_and_isolates_users() {
        let store = InMemoryStore::default();
        let mk = |content: &str, at: i64| SubtitleUploadRow {
            lang: "es".into(),
            tmdb_id: 70523,
            season_number: 1,
            episode_number: 3,
            file_name: Some("ep3.srt".into()),
            content: content.into(),
            created_at_ms: at,
        };
        store
            .subtitle_upload_put("u1", mk("v1", 1000))
            .await
            .unwrap();
        store
            .subtitle_upload_put("u1", mk("v2", 2000))
            .await
            .unwrap();

        let hit = store
            .subtitle_upload_get("u1", "es", 70523, 1, 3)
            .await
            .unwrap()
            .expect("identity hit");
        assert_eq!(hit.content, "v2", "re-upload replaces, never duplicates");

        // Every identity column scopes the lookup; other users see nothing.
        assert!(store
            .subtitle_upload_get("u1", "es", 70523, 1, 4)
            .await
            .unwrap()
            .is_none());
        assert!(store
            .subtitle_upload_get("u1", "es", 70523, 2, 3)
            .await
            .unwrap()
            .is_none());
        assert!(store
            .subtitle_upload_get("u1", "ja", 70523, 1, 3)
            .await
            .unwrap()
            .is_none());
        assert!(store
            .subtitle_upload_get("u2", "es", 70523, 1, 3)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn api_key_mark_exhausted_updates_the_row() {
        let store = InMemoryStore::default();
        let row = ApiKeyRow {
            id: "k1".into(),
            provider: "opensubtitles".into(),
            key_value: "abc".into(),
            label: None,
            exhausted_until_ms: 0,
            created_at_ms: 1000,
            sealed: false,
            model: None,
        };
        store.api_key_put("u1", row, KeyCaps::NONE).await.unwrap();
        store
            .api_key_mark_exhausted("u1", "k1", 99_000)
            .await
            .unwrap();
        let keys = store.api_keys("u1", Some("opensubtitles")).await.unwrap();
        assert_eq!(keys[0].exhausted_until_ms, 99_000);
        // Another user cannot poison the row.
        store.api_key_mark_exhausted("u2", "k1", 5).await.unwrap();
        assert_eq!(
            store.api_keys("u1", None).await.unwrap()[0].exhausted_until_ms,
            99_000
        );
    }

    #[tokio::test]
    async fn sessions_are_idempotent_isolated_and_window_scoped() {
        use savi_core::engagement::{ActivityKind, EngagementSession};

        let store = InMemoryStore::default();
        let base = 1_700_000_000_000i64;
        let mk = |id: &str, user_started: i64, lang: &str| EngagementSession {
            id: id.into(),
            kind: ActivityKind::Watch,
            lang: lang.into(),
            source: Some("watch:ep1".into()),
            engaged_ms: 60_000,
            started_at_ms: user_started,
            ended_at_ms: user_started + 60_000,
            tz_offset_min: -180,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: user_started,
        };

        let batch = EventBatch {
            sessions: vec![
                mk("s1", base, "es"),
                mk("s2", base + 3_600_000, "ja"),
            ],
            ..Default::default()
        };
        let res = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(res.stored, 2);

        // Replay is a no-op — a session carries minutes of credit, so a
        // double-insert would inflate every downstream stat.
        assert_eq!(store.ingest("u1", batch).await.unwrap().stored, 0);

        let all = store
            .sessions("u1", None, base - 1, base + 10_000_000)
            .await
            .unwrap();
        assert_eq!(all.len(), 2);
        assert!(
            all[0].started_at_ms <= all[1].started_at_ms,
            "ordered by start"
        );

        // Language filter and the half-open window.
        let es = store
            .sessions("u1", Some("es"), base - 1, base + 10_000_000)
            .await
            .unwrap();
        assert_eq!(es.len(), 1);
        assert_eq!(es[0].id, "s1");

        let excl = store
            .sessions("u1", None, base, base + 3_600_000)
            .await
            .unwrap();
        assert_eq!(excl.len(), 1, "to_ms is exclusive, from_ms inclusive");
        assert_eq!(excl[0].id, "s1");

        // Another user sees none of it.
        assert!(store
            .sessions("u2", None, 0, i64::MAX)
            .await
            .unwrap()
            .is_empty());
    }

    /// SV-49: the store-side filter behind the gap-bridging read. One rule
    /// with `is_deliberate_bundle` — prefix match, and the `maccatalyst.`
    /// wrapper unwrapped — plus the `ambient:` source shape; rows the
    /// bridging could never use stay in the store.
    #[tokio::test]
    async fn deliberate_ambient_sessions_filter_in_the_store() {
        use savi_core::engagement::{ActivityKind, EngagementSession};

        let store = InMemoryStore::default();
        let base = 1_700_000_000_000i64;
        let mk = |id: &str, kind: ActivityKind, source: Option<&str>| {
            EngagementSession {
                id: id.into(),
                kind,
                lang: "es".into(),
                source: source.map(String::from),
                engaged_ms: 60_000,
                started_at_ms: base,
                ended_at_ms: base + 60_000,
                tz_offset_min: 0,
                speaking_ms: None,
                spoken_token_count: None,
                gloss_mode: None,
                created_at_ms: base,
            }
        };
        let batch = EventBatch {
            sessions: vec![
                mk(
                    "hit",
                    ActivityKind::Ambient,
                    Some("ambient:com.rosettastone.Learn"),
                ),
                // The Catalyst wrapper must not hide a named app.
                mk(
                    "wrapped",
                    ActivityKind::Ambient,
                    Some(concat!(
                        "ambient:maccatalyst.com.",
                        "rosettastone.totale.companionhd"
                    )),
                ),
                // A prefix match is case-insensitive on the bundle.
                mk(
                    "cased",
                    ActivityKind::Ambient,
                    Some("ambient:com.Rosettastone.Other"),
                ),
                mk(
                    "other-app",
                    ActivityKind::Ambient,
                    Some("ambient:com.spotify.client"),
                ),
                // Not an `ambient:` source — bridging strips that prefix, so a
                // row without it can never be used.
                mk("not-ambient-src", ActivityKind::Watch, Some("watch:ep1")),
                mk("no-src", ActivityKind::Ambient, None),
            ],
            ..Default::default()
        };
        store.ingest("u1", batch).await.unwrap();

        let bundles = vec!["com.rosettastone".to_string()];
        let got = store
            .deliberate_ambient_sessions(
                "u1",
                Some("es"),
                base - 1,
                base + 3_600_000,
                &bundles,
            )
            .await
            .unwrap();
        let mut ids: Vec<&str> = got.iter().map(|s| s.id.as_str()).collect();
        ids.sort_unstable();
        assert_eq!(
            ids,
            ["cased", "hit", "wrapped"],
            "exactly the named app's ambient rows"
        );

        // The counter models the wire: only the rows RETURNED are charged.
        assert_eq!(
            store.session_rows_served(),
            3,
            "unreturned rows must not be charged"
        );

        // No named apps, no rows — the un-named path never pays at all.
        let none = store
            .deliberate_ambient_sessions(
                "u1",
                Some("es"),
                base - 1,
                base + 3_600_000,
                &[],
            )
            .await
            .unwrap();
        assert!(none.is_empty());
    }

    #[tokio::test]
    async fn an_unusable_session_is_counted_stored_so_the_client_can_ack() {
        use savi_core::engagement::{ActivityKind, EngagementSession};

        let store = InMemoryStore::default();
        let junk = EngagementSession {
            id: "bad".into(),
            kind: ActivityKind::Watch,
            lang: "es".into(),
            source: None,
            engaged_ms: 0, // nothing to credit
            started_at_ms: 1_700_000_000_000,
            ended_at_ms: 1_700_000_000_000,
            tz_offset_min: 0,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: 1_700_000_000_000,
        };
        let res = store
            .ingest(
                "u1",
                EventBatch {
                    sessions: vec![junk],
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        // Counted, so the daemon acks and drops it from the outbox — refusing
        // it would wedge that client's queue forever.
        assert_eq!(res.stored, 1);
        assert!(store
            .sessions("u1", None, 0, i64::MAX)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn ingest_is_idempotent_and_assigns_monotonic_seq() {
        let store = InMemoryStore::default();
        let e = TokenEncounter::new("ja", "黙秘", None);
        let batch = EventBatch {
            encounters: vec![e.clone()],
            ..Default::default()
        };

        let r1 = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(r1.stored, 1);
        // Replay: dedup, nothing new stored, seq unchanged.
        let r2 = store.ingest("u1", batch).await.unwrap();
        assert_eq!(r2.stored, 0);
        assert_eq!(r1.max_seq, r2.max_seq);
    }

    #[tokio::test]
    async fn streams_are_per_user() {
        let store = InMemoryStore::default();
        store
            .ingest(
                "u1",
                EventBatch {
                    encounters: vec![TokenEncounter::new("ja", "黙秘", None)],
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        store
            .ingest(
                "u2",
                EventBatch {
                    encounters: vec![TokenEncounter::new("ja", "容疑者", None)],
                    ..Default::default()
                },
            )
            .await
            .unwrap();

        let (encs, _acts, _revs) = store.streams("u1", "ja").await.unwrap();
        assert_eq!(encs.len(), 1, "u1 must not see u2's events");
        assert_eq!(encs[0].surface, "黙秘");
    }

    #[tokio::test]
    async fn review_stream_ingests_dedups_and_serves_per_user() {
        use savi_core::review::{Direction, ReviewEvent};
        let store = InMemoryStore::default();
        let r = ReviewEvent::new(
            "es",
            "llevar",
            "to carry",
            Direction::Comprehension,
            3,
        );
        let batch = EventBatch {
            reviews: vec![r.clone()],
            ..Default::default()
        };

        let p1 = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(p1.stored, 1);
        let p2 = store.ingest("u1", batch).await.unwrap();
        assert_eq!(
            p2.stored, 0,
            "review ingest is idempotent on the client UUID"
        );

        let (_encs, _acts, revs) = store.streams("u1", "es").await.unwrap();
        assert_eq!(revs.len(), 1);
        assert_eq!(revs[0].sense_key, "carry");
        let (_e2, _a2, revs2) = store.streams("u2", "es").await.unwrap();
        assert!(revs2.is_empty(), "u2 must not see u1's reviews");
    }

    // ── Settings decomposition (SV-16) ───────────────────────────────────────

    fn leaf(key: &str, value: &str, ty: &str, v: i64, ts: i64) -> Leaf {
        Leaf {
            key: key.into(),
            value: value.into(),
            value_type: ty.into(),
            version: v,
            updated_at_ms: ts,
        }
    }

    #[test]
    fn flatten_and_reassemble_round_trip_an_object() {
        let v = serde_json::json!({ "enabled": true,
             "vaultPath": "Learning/Savi",
             "vaultFolderId": null });
        let leaves = flatten("audioSync", &v).unwrap();
        let keys: Vec<_> = leaves.iter().map(|(k, _, _)| k.as_str()).collect();
        assert!(keys.contains(&"audioSync.enabled"));
        assert!(keys.contains(&"audioSync.vaultPath"));
        assert!(keys.contains(&"audioSync.vaultFolderId"));
        let stored: Vec<Leaf> = leaves
            .iter()
            .map(|(k, val, t)| leaf(k, val, t, 1, 1))
            .collect();
        assert_eq!(
            reassemble("audioSync", &stored),
            v,
            "leaves reassemble to the original object"
        );
    }

    #[test]
    fn scalar_setting_round_trips_without_wrapping() {
        let v = serde_json::json!("hello");
        let leaves = flatten("greeting", &v).unwrap();
        assert_eq!(leaves.len(), 1);
        assert_eq!(
            leaves[0].0, "greeting",
            "a scalar keys exactly the top key"
        );
        assert_eq!(
            reassemble(
                "greeting",
                &[leaf("greeting", "hello", "string", 1, 1)]
            ),
            v
        );
    }

    #[test]
    fn type_fidelity_is_preserved() {
        assert_eq!(leaf_to_json("true", "bool"), serde_json::json!(true));
        assert_eq!(leaf_to_json("false", "bool"), serde_json::json!(false));
        assert_eq!(leaf_to_json("42", "number"), serde_json::json!(42));
        assert_eq!(leaf_to_json("hi", "string"), serde_json::json!("hi"));
        assert_eq!(leaf_to_json("", "null"), serde_json::Value::Null);
    }

    #[test]
    fn flatten_rejects_arrays() {
        assert!(flatten("k", &serde_json::json!([1, 2, 3])).is_err());
    }

    #[tokio::test]
    async fn in_memory_settings_decompose_and_reassemble() {
        let store = InMemoryStore::default();
        let v = serde_json::json!({ "enabled": true,
             "vaultPath": "Learning/Savi",
             "vaultFolderId": null });
        let row = store
            .put_setting("u1", "audioSync", v.clone(), 100)
            .await
            .unwrap();
        assert_eq!(row.value, v);
        assert_eq!(row.version, 1);
        assert_eq!(row.updated_at_ms, 100);
        // GET reassembles the identical object.
        let all = store.settings("u1").await.unwrap();
        assert_eq!(all["audioSync"].value, v);

        // A later write that drops a field removes that leaf; version bumps.
        let v2 = serde_json::json!({ "enabled": false });
        let row2 = store
            .put_setting("u1", "audioSync", v2.clone(), 200)
            .await
            .unwrap();
        assert_eq!(row2.value, v2);
        assert_eq!(row2.version, 2);
        assert_eq!(store.settings("u1").await.unwrap()["audioSync"].value, v2);

        // A stale write is rejected atomically (returns the winner, no bump).
        let stale = store
            .put_setting(
                "u1",
                "audioSync",
                serde_json::json!({ "enabled": true }),
                150,
            )
            .await
            .unwrap();
        assert_eq!(stale.value, v2, "stale write must not apply");
        assert_eq!(
            stale.version, 2,
            "rejected write must not bump the version"
        );
    }
}

#[cfg(test)]
mod rollup_tests {
    use super::*;
    use savi_core::engagement::{
        bucket_over, speech_over, top_sources_over, totals_over, ActivityKind,
        DEFAULT_BUCKET_MS,
    };

    const T0: i64 = 1_753_189_200_000; // a 15-minute bucket boundary in UTC

    fn session(
        kind: ActivityKind,
        source: &str,
        at: i64,
        engaged_ms: i64,
        speech: Option<(i64, i64)>,
    ) -> EngagementSession {
        let mut s = EngagementSession::new(
            kind,
            "es",
            engaged_ms,
            Some(source.to_string()),
        );
        s.started_at_ms = T0 + at;
        s.ended_at_ms = s.started_at_ms + engaged_ms;
        if let Some((ms, tokens)) = speech {
            s.speaking_ms = Some(ms);
            s.spoken_token_count = Some(tokens);
        }
        s
    }

    /// Several sessions sharing a bucket, several sharing a bucket but NOT a
    /// source, and one in a later bucket — the shapes the grouping has to keep
    /// apart.
    fn history() -> Vec<EngagementSession> {
        vec![
            session(
                ActivityKind::Watch,
                "watch:ep1",
                0,
                60_000,
                Some((30_000, 90)),
            ),
            session(
                ActivityKind::Watch,
                "watch:ep1",
                60_000,
                45_000,
                Some((20_000, 60)),
            ),
            session(
                ActivityKind::Ambient,
                "ambient:com.spotify",
                120_000,
                30_000,
                None,
            ),
            session(
                ActivityKind::Watch,
                "watch:ep2",
                180_000,
                15_000,
                Some((5_000, 10)),
            ),
            session(
                ActivityKind::Relisten,
                "relisten:ep1",
                30 * 60_000,
                90_000,
                None,
            ),
        ]
    }

    /// The property the whole optimisation rests on: every stats fold must give
    /// the same answer over grouped rows as over the rows they replace. If this
    /// drifts, the chart silently changes shape.
    #[test]
    fn rolled_up_sessions_fold_identically_to_the_rows_they_replace() {
        let raw = history();
        let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

        assert!(
            rolled.len() < raw.len(),
            "the grouping must actually collapse rows"
        );
        assert_eq!(
            bucket_over(&raw, DEFAULT_BUCKET_MS),
            bucket_over(&rolled, DEFAULT_BUCKET_MS)
        );
        assert_eq!(totals_over(&raw), totals_over(&rolled));
        assert_eq!(speech_over(&raw), speech_over(&rolled));
        assert_eq!(top_sources_over(&raw), top_sources_over(&rolled));
    }

    /// `source` must stay in the grain. The stats read re-projects `ambient`
    /// sessions by app name at READ time (the `deliberateApps` setting), so
    /// collapsing two apps into one row would bake in a `kind` that is meant to
    /// stay re-derivable — and silently break that setting on history.
    #[test]
    fn two_apps_in_one_bucket_stay_separable() {
        let raw = vec![
            session(
                ActivityKind::Ambient,
                "ambient:com.spotify",
                0,
                60_000,
                None,
            ),
            session(
                ActivityKind::Ambient,
                "ambient:com.anki",
                60_000,
                30_000,
                None,
            ),
        ];
        let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

        assert_eq!(
            rolled.len(),
            2,
            "same bucket + same kind, different app: must not merge"
        );
        assert_eq!(top_sources_over(&raw), top_sources_over(&rolled));
    }

    /// A group where nobody measured speech must stay ABSENT, not become zero —
    /// `sanitize` drops a lone half and downstream code reads absence as "no
    /// data", never as 0 WPM.
    #[test]
    fn a_group_with_no_speech_data_reports_none_not_zero() {
        let raw = vec![session(
            ActivityKind::Ambient,
            "ambient:com.spotify",
            0,
            60_000,
            None,
        )];
        let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

        assert_eq!(rolled[0].speaking_ms, None);
        assert_eq!(rolled[0].spoken_token_count, None);
    }

    /// Bucketing must FLOOR, not truncate toward zero.
    ///
    /// savi-core says this twice: `/` would fold the last bucket of 1969 into
    /// the first of 1970. The Rust path uses `div_euclid`; the Postgres path
    /// shipped with plain `/` and therefore disagreed on exactly that case.
    /// Pinned here because the SQL half cannot be tested without a database,
    /// so this is the only guard the default suite can offer.
    #[test]
    fn a_pre_epoch_instant_floors_like_savi_core() {
        // inside the last bucket of 1969
        let before_epoch = -DEFAULT_BUCKET_MS / 2;
        let mut s =
            EngagementSession::new(ActivityKind::Ambient, "es", 1_000, None);
        s.started_at_ms = before_epoch;
        s.ended_at_ms = before_epoch + 1_000;

        let rolled = roll_up_sessions(&[s], DEFAULT_BUCKET_MS);

        assert_eq!(
            rolled[0].started_at_ms,
            before_epoch.div_euclid(DEFAULT_BUCKET_MS) * DEFAULT_BUCKET_MS,
            "must floor: truncation toward zero would land it in the 1970 \
                 bucket"
        );
        assert!(
            rolled[0].started_at_ms < 0,
            "a pre-1970 instant stays pre-1970"
        );
    }

    /// Fields that do not aggregate must be cleared, not inherited from
    /// whichever session sorted first — a group can span timezones, and the
    /// Postgres path cannot carry them at all.
    #[test]
    fn non_aggregatable_fields_are_cleared_not_inherited() {
        let mut a = session(ActivityKind::Watch, "watch:ep1", 0, 60_000, None);
        a.tz_offset_min = -180;
        let mut b =
            session(ActivityKind::Watch, "watch:ep1", 1_000, 60_000, None);
        b.tz_offset_min = 540;

        let rolled = roll_up_sessions(&[a, b], DEFAULT_BUCKET_MS);

        assert_eq!(rolled.len(), 1);
        assert_eq!(
            rolled[0].tz_offset_min, 0,
            "no member's timezone may be presented as the group's"
        );
    }

    /// Grouping is per bucket width, so a coarser read collapses further while
    /// still agreeing with the raw fold at that width.
    #[test]
    fn the_grain_follows_the_requested_bucket_width() {
        let raw = history();
        let hourly = roll_up_sessions(&raw, 3_600_000);

        assert_eq!(
            bucket_over(&raw, 3_600_000),
            bucket_over(&hourly, 3_600_000)
        );
        assert!(
            hourly.len() <= roll_up_sessions(&raw, DEFAULT_BUCKET_MS).len()
        );
    }
}
