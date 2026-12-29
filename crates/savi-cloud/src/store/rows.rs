use super::{Serialize, Streams};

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
