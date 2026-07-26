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
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::engagement::EngagementSession;
use savi_core::event::now_ms;
use savi_core::review::ReviewEvent;
use savi_core::sync::{EventBatch, PushResponse};

use crate::posters::PosterRow;
use serde::Serialize;

/// Raw streams for one user + language, for Level-2 projection.
pub type Streams = (Vec<TokenEncounter>, Vec<LearningAction>, Vec<ReviewEvent>);

/// One setting as seen by the HTTP layer (the reassembled object + LWW meta).
/// The wire shape is unchanged; the STORAGE is decomposed into typed scalar rows
/// (SV-16 chore) — see the `settings` table doc and `flatten`/`reassemble` below.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingRow {
    pub value: serde_json::Value,
    pub version: i64,
    pub updated_at_ms: i64,
}

// ── Settings decomposition (SV-16: no raw JSON persisted) ────────────────────
//
// A setting value is stored NOT as one JSON blob but as one row per scalar leaf:
// `key` is the flattened dotted path (`audioSync.enabled`), `value` the scalar
// as text, `value_type` its JSON type. On read the leaves reassemble into the
// original nested value, so the `/v2/settings` contract is unchanged.

/// A stored leaf: dotted key + typed scalar + LWW meta. All leaves of one
/// top-level key share a `version` and `updated_at_ms` (they are written atomically).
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

fn insert_path(map: &mut serde_json::Map<String, serde_json::Value>, path: &str, value: serde_json::Value) {
    match path.split_once('.') {
        None => {
            map.insert(path.to_string(), value);
        }
        Some((head, rest)) => {
            let entry =
                map.entry(head.to_string()).or_insert_with(|| serde_json::Value::Object(Default::default()));
            if let serde_json::Value::Object(child) = entry {
                insert_path(child, rest, value);
            }
        }
    }
}

/// Reassemble the leaves of ONE top-level key into its nested value. A single
/// leaf keyed exactly `top_key` is a scalar; otherwise dotted keys build objects.
fn reassemble(top_key: &str, leaves: &[Leaf]) -> serde_json::Value {
    if leaves.len() == 1 && leaves[0].key == top_key {
        return leaf_to_json(&leaves[0].value, &leaves[0].value_type);
    }
    let prefix = format!("{top_key}.");
    let mut root = serde_json::Map::new();
    for leaf in leaves {
        let path = leaf.key.strip_prefix(&prefix).unwrap_or(&leaf.key);
        insert_path(&mut root, path, leaf_to_json(&leaf.value, &leaf.value_type));
    }
    serde_json::Value::Object(root)
}

/// Build the returned `SettingRow` from a top-level key's current leaves. Empty
/// leaves (an empty object was stored) reassemble to `{}`; `fallback_*` seed the
/// meta so a just-applied empty write still reports a sane version/timestamp.
fn setting_row_from_leaves(top_key: &str, leaves: &[Leaf], fallback_version: i64, fallback_ts: i64) -> SettingRow {
    SettingRow {
        value: reassemble(top_key, leaves),
        version: leaves.iter().map(|l| l.version).max().unwrap_or(fallback_version),
        updated_at_ms: leaves.iter().map(|l| l.updated_at_ms).max().unwrap_or(fallback_ts),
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

#[async_trait]
pub trait Store: Send + Sync {
    /// Ingest a batch for a user. Idempotent on the client UUID; assigns a
    /// monotonic server `seq` to each newly stored row.
    async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse>;

    /// Raw encounter + action streams for one user + language.
    async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams>;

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

    /// All settings rows for one user, keyed by setting name.
    async fn settings(&self, user_id: &str) -> anyhow::Result<BTreeMap<String, SettingRow>>;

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

    /// The user's sealed Drive refresh token, if connected.
    async fn drive_token_get(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>>;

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
    async fn drive_token_confirm(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>>;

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
    async fn oauth_state_take(&self, state: &str) -> anyhow::Result<Option<OauthStateRow>>;

    /// A cached artwork lookup. GLOBAL, not per-user — a show's poster is a
    /// fact about the show.
    async fn poster_get(&self, show_key: &str) -> anyhow::Result<Option<PosterRow>>;

    /// Upsert a lookup (a match or a recorded miss).
    async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()>;
}

// ── In-memory store ─────────────────────────────────────────────────────────

#[derive(Default)]
struct Inner {
    seq: i64,
    encounters: Vec<(String, i64, TokenEncounter)>,
    actions: Vec<(String, i64, LearningAction)>,
    sessions: Vec<(String, i64, EngagementSession)>,
    reviews: Vec<(String, i64, ReviewEvent)>,
    seen: HashSet<String>,
    /// (user_id, leaf_key) → leaf. Settings are stored decomposed into typed
    /// scalar leaves (SV-16), same as the Postgres table; reads reassemble them.
    settings: HashMap<(String, String), Leaf>,
    drive_tokens: HashMap<String, DriveTokenRow>,
    oauth_states: HashMap<String, OauthStateRow>,
    posters: HashMap<String, PosterRow>,
}

/// In-memory event log — the FakeCloud semantics, production-shaped: monotonic
/// `seq`, UUID dedup, per-user isolation. Used by the test suite and as a
/// zero-dependency local backend.
#[derive(Default)]
pub struct InMemoryStore {
    inner: Mutex<Inner>,
}

#[async_trait]
impl Store for InMemoryStore {
    async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse> {
        let mut inner = self.inner.lock().unwrap();
        let mut stored = 0;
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
        Ok(PushResponse { stored, max_seq: inner.seq })
    }

    async fn sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>> {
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
        Ok(out)
    }

    async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams> {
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

    async fn settings(&self, user_id: &str) -> anyhow::Result<BTreeMap<String, SettingRow>> {
        let inner = self.inner.lock().unwrap();
        // Group this user's leaves by top-level key, reassemble each.
        let mut groups: BTreeMap<String, Vec<Leaf>> = BTreeMap::new();
        for ((u, leaf_key), leaf) in inner.settings.iter() {
            if u == user_id {
                groups.entry(top_key_of(leaf_key).to_string()).or_default().push(leaf.clone());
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
        // Top-key-level LWW: the whole object replaces atomically iff its clock is
        // >= the newest stored leaf under this key (leaves move in lockstep).
        let prefix = format!("{key}.");
        let existing: Vec<(String, String)> = inner
            .settings
            .keys()
            .filter(|(u, k)| u == user_id && (k == key || k.starts_with(&prefix)))
            .cloned()
            .collect();
        let cur_max_ts = existing.iter().map(|k| inner.settings[k].updated_at_ms).max();
        let new_version = existing.iter().map(|k| inner.settings[k].version).max().unwrap_or(0) + 1;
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
        // Reassemble the current (post-write) state under `key` — the winning row.
        let current: Vec<Leaf> = inner
            .settings
            .iter()
            .filter(|((u, k), _)| u == user_id && (k == key || k.starts_with(&prefix)))
            .map(|(_, leaf)| leaf.clone())
            .collect();
        Ok(setting_row_from_leaves(key, &current, new_version, updated_at_ms))
    }

    async fn drive_token_get(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>> {
        Ok(self.inner.lock().unwrap().drive_tokens.get(user_id).cloned())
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
        let created_at_ms =
            inner.drive_tokens.get(user_id).map(|r| r.created_at_ms).unwrap_or(now_ms);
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

    async fn drive_token_confirm(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>> {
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
        inner.oauth_states.retain(|_, row| now_ms - row.created_at_ms <= OAUTH_STATE_TTL_MS);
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

    async fn oauth_state_take(&self, state: &str) -> anyhow::Result<Option<OauthStateRow>> {
        Ok(self.inner.lock().unwrap().oauth_states.remove(state))
    }

    async fn poster_get(&self, show_key: &str) -> anyhow::Result<Option<PosterRow>> {
        Ok(self.inner.lock().unwrap().posters.get(show_key).cloned())
    }

    async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()> {
        self.inner.lock().unwrap().posters.insert(row.show_key.clone(), row);
        Ok(())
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
const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init.sql", include_str!("../migrations/0001_init.sql")),
    ("0002_drive.sql", include_str!("../migrations/0002_drive.sql")),
    ("0003_settings_kv.sql", include_str!("../migrations/0003_settings_kv.sql")),
    ("0004_encounters_glossed.sql", include_str!("../migrations/0004_encounters_glossed.sql")),
    ("0005_engagement_sessions.sql", include_str!("../migrations/0005_engagement_sessions.sql")),
    ("0006_show_posters.sql", include_str!("../migrations/0006_show_posters.sql")),
    // SV-20 authored this as 0005, colliding with SV-21's engagement_sessions —
    // the two branches never saw each other. Renumbered on merge, which is safe
    // here because these are idempotent and re-applied in full on every boot
    // (there is no applied-version table to confuse).
    ("0007_review.sql", include_str!("../migrations/0007_review.sql")),
];

#[cfg(feature = "postgres")]
pub use pg::PgStore;

#[cfg(feature = "postgres")]
mod pg {
    use super::*;
    use savi_core::encounter::ActionKind;
    use savi_core::engagement::ActivityKind;
    use sqlx::postgres::{PgConnectOptions, PgPool, PgRow};
    use sqlx::Row;
    use std::str::FromStr;

    /// Supabase Postgres backend. A single `events_seq` sequence stamps both
    /// tables so the pull stream is globally ordered. Idempotency is the
    /// `id` primary key + `ON CONFLICT DO NOTHING`.
    pub struct PgStore {
        pool: PgPool,
    }

    impl PgStore {
        pub async fn connect(database_url: &str) -> anyhow::Result<Self> {
            // Supabase's transaction-mode pooler multiplexes server backends,
            // which breaks sqlx's assumption that a prepared statement persists
            // on "its" connection. `statement_cache_capacity(0)` stops sqlx from
            // caching prepared statements, so it never relies on one still
            // existing server-side — which is what makes the per-operation
            // `DEALLOCATE ALL` (see `deallocate_all`) safe rather than a source
            // of "prepared statement does not exist" cache-staleness errors.
            let opts = PgConnectOptions::from_str(database_url)?.statement_cache_capacity(0);
            let pool = PgPool::connect_with(opts).await?;
            Ok(Self { pool })
        }

        /// Apply the embedded schema. Idempotent (`IF NOT EXISTS`).
        pub async fn migrate(&self) -> anyhow::Result<()> {
            for (name, sql) in super::MIGRATIONS {
                sqlx::raw_sql(sql)
                    .execute(&self.pool)
                    .await
                    .map_err(|e| anyhow::anyhow!("migration {name} failed: {e}"))?;
            }
            Ok(())
        }

        /// Drop any prepared statements left on the connection's backend.
        /// Supabase's transaction pooler multiplexes server backends, so sqlx's
        /// named prepared statements leak across runs and collide ("sqlx_s_N
        /// already exists"). `DEALLOCATE ALL` runs over the SIMPLE protocol (no
        /// Parse, so it can't itself collide) and wipes the slate. Called at the
        /// start of each operation; the pool hands sequential calls the same
        /// (MRU) connection, so the just-cleared backend carries into the
        /// queries that follow.
        async fn deallocate_all(&self) -> anyhow::Result<()> {
            sqlx::raw_sql("DEALLOCATE ALL").execute(&self.pool).await?;
            Ok(())
        }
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
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_session(row: &PgRow) -> EngagementSession {
        let kind: String = row.get("kind");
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

    #[async_trait]
    impl Store for PgStore {
        async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse> {
            self.deallocate_all().await?;
            let mut tx = self.pool.begin().await?;
            let mut stored = 0usize;
            for e in &batch.encounters {
                let res = sqlx::query(
                    "INSERT INTO token_encounters
                       (id, user_id, lang, surface, reading, pos, source, encounter_context, gloss, occurred_at_ms, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&e.id)
                .bind(user_id)
                .bind(&e.lang)
                .bind(&e.surface)
                .bind(&e.reading)
                .bind(&e.pos)
                .bind(&e.source)
                .bind(e.encounter_context.as_str())
                .bind(&e.gloss)
                .bind(e.occurred_at_ms)
                .bind(e.created_at_ms)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            for a in &batch.actions {
                let res = sqlx::query(
                    "INSERT INTO learning_actions
                       (id, user_id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&a.id)
                .bind(user_id)
                .bind(a.kind.as_str())
                .bind(&a.lang)
                .bind(&a.lemma)
                .bind(&a.pos)
                .bind(&a.source)
                .bind(a.interval_days)
                .bind(a.occurred_at_ms)
                .bind(a.created_at_ms)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            for s in &batch.sessions {
                // Clamped, never rejected: the daemon outbox retries until it
                // is acked, so refusing a row would wedge that client's queue
                // forever. A row left with no credit is skipped but still
                // counted as stored, so the client acks it and moves on.
                let mut s = s.clone();
                if !s.sanitize(now_ms()) {
                    stored += 1;
                    continue;
                }
                let res = sqlx::query(
                    "INSERT INTO engagement_sessions
                       (id, user_id, kind, lang, source, engaged_ms, started_at_ms, ended_at_ms, tz_offset_min, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&s.id)
                .bind(user_id)
                .bind(s.kind.as_str())
                .bind(&s.lang)
                .bind(&s.source)
                .bind(s.engaged_ms)
                .bind(s.started_at_ms)
                .bind(s.ended_at_ms)
                .bind(s.tz_offset_min)
                .bind(s.created_at_ms)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            for r in &batch.reviews {
                let res = sqlx::query(
                    "INSERT INTO review_events
                       (id, user_id, lang, lemma, sense_key, gloss, direction, rating, occurred_at_ms, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&r.id)
                .bind(user_id)
                .bind(&r.lang)
                .bind(&r.lemma)
                .bind(&r.sense_key)
                .bind(&r.gloss)
                .bind(r.direction.as_str())
                .bind(r.rating as i16)
                .bind(r.occurred_at_ms)
                .bind(r.created_at_ms)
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

        async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams> {
            self.deallocate_all().await?;
            let enc_rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, encounter_context, gloss, occurred_at_ms, created_at_ms
                 FROM token_encounters WHERE user_id = $1 AND lang = $2 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let act_rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms
                 FROM learning_actions WHERE user_id = $1 AND lang = $2 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let rev_rows = sqlx::query(
                "SELECT id, lang, lemma, sense_key, gloss, direction, rating, occurred_at_ms, created_at_ms
                 FROM review_events WHERE user_id = $1 AND lang = $2 ORDER BY occurred_at_ms ASC",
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

        async fn sessions(
            &self,
            user_id: &str,
            lang: Option<&str>,
            from_ms: i64,
            to_ms: i64,
        ) -> anyhow::Result<Vec<EngagementSession>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT id, kind, lang, source, engaged_ms, started_at_ms, ended_at_ms, tz_offset_min, created_at_ms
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

        async fn settings(
            &self,
            user_id: &str,
        ) -> anyhow::Result<std::collections::BTreeMap<String, SettingRow>> {
            self.deallocate_all().await?;
            let rows = sqlx::query(
                "SELECT key, value, value_type, version, updated_at_ms
                 FROM settings WHERE user_id = $1",
            )
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
            // Group leaves by top-level key, reassemble each into its value.
            let mut groups: std::collections::BTreeMap<String, Vec<Leaf>> = std::collections::BTreeMap::new();
            for row in &rows {
                let leaf = row_to_leaf(row);
                groups.entry(top_key_of(&leaf.key).to_string()).or_default().push(leaf);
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
            let leaves = flatten(key, &value).map_err(|e| anyhow::anyhow!(e))?;
            let mut tx = self.pool.begin().await?;
            // Top-key-level LWW: the object's leaves are written atomically, so the
            // whole write applies iff its clock is >= the newest stored leaf.
            let meta = sqlx::query(
                "SELECT COALESCE(MAX(updated_at_ms), 0) AS max_ts,
                        COALESCE(MAX(version), 0) AS max_ver,
                        COUNT(*) AS n
                 FROM settings WHERE user_id = $1 AND (key = $2 OR starts_with(key, $2 || '.'))",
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
                    "DELETE FROM settings WHERE user_id = $1 AND (key = $2 OR starts_with(key, $2 || '.'))",
                )
                .bind(user_id)
                .bind(key)
                .execute(&mut *tx)
                .await?;
                for (leaf_key, val, vtype) in &leaves {
                    sqlx::query(
                        "INSERT INTO settings (user_id, key, value, value_type, version, updated_at_ms)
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
                "SELECT key, value, value_type, version, updated_at_ms FROM settings
                 WHERE user_id = $1 AND (key = $2 OR starts_with(key, $2 || '.'))",
            )
            .bind(user_id)
            .bind(key)
            .fetch_all(&mut *tx)
            .await?;
            tx.commit().await?;
            let current: Vec<Leaf> = rows.iter().map(row_to_leaf).collect();
            Ok(setting_row_from_leaves(key, &current, new_version, updated_at_ms))
        }

        async fn drive_token_get(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT refresh_token_enc, google_email, confirmed, scope, created_at_ms, updated_at_ms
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
                   (user_id, refresh_token_enc, google_email, confirmed, scope, created_at_ms, updated_at_ms)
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

        async fn drive_token_confirm(&self, user_id: &str) -> anyhow::Result<Option<DriveTokenRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "UPDATE drive_tokens SET confirmed = TRUE WHERE user_id = $1
                 RETURNING refresh_token_enc, google_email, confirmed, scope, created_at_ms, updated_at_ms",
            )
            .bind(user_id)
            .fetch_optional(&self.pool)
            .await?;
            Ok(row.as_ref().map(drive_token_row))
        }

        async fn drive_token_delete(&self, user_id: &str) -> anyhow::Result<()> {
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
            sqlx::query("DELETE FROM drive_oauth_states WHERE created_at_ms < $1")
                .bind(now_ms - OAUTH_STATE_TTL_MS)
                .execute(&self.pool)
                .await?;
            sqlx::query(
                "INSERT INTO drive_oauth_states (state, user_id, pkce_verifier, created_at_ms)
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

        async fn oauth_state_take(&self, state: &str) -> anyhow::Result<Option<OauthStateRow>> {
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

        async fn poster_get(&self, show_key: &str) -> anyhow::Result<Option<PosterRow>> {
            self.deallocate_all().await?;
            let row = sqlx::query(
                "SELECT show_key, title, year, poster_path, backdrop_path, tmdb_id, tmdb_kind,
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
                   (show_key, title, year, poster_path, backdrop_path, tmdb_id, tmdb_kind, miss, fetched_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                 ON CONFLICT (show_key) DO UPDATE SET
                   title = EXCLUDED.title, year = EXCLUDED.year,
                   poster_path = EXCLUDED.poster_path, backdrop_path = EXCLUDED.backdrop_path,
                   tmdb_id = EXCLUDED.tmdb_id, tmdb_kind = EXCLUDED.tmdb_kind,
                   miss = EXCLUDED.miss, fetched_at_ms = EXCLUDED.fetched_at_ms",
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
    }

    /// Decode a `settings` leaf row (`key, value, value_type, version, updated_at_ms`).
    fn row_to_leaf(row: &PgRow) -> Leaf {
        Leaf {
            key: row.get("key"),
            value: row.get("value"),
            value_type: row.get("value_type"),
            version: row.get("version"),
            updated_at_ms: row.get("updated_at_ms"),
        }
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

    #[test]
    fn all_migration_files_are_embedded_in_order() {
        // The deployed container has no migrations/ directory — the SQL is
        // embedded at compile time. A file on disk that never made it into
        // MIGRATIONS therefore just doesn't run, and the omission surfaces only
        // in production, as "relation does not exist" on the first request that
        // touches the new table. Catch it here instead.
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
            .expect("migrations directory")
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".sql"))
            .collect();
        on_disk.sort();

        let embedded: Vec<String> = MIGRATIONS.iter().map(|(n, _)| n.to_string()).collect();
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
            created_at_ms: user_started,
        };

        let batch = EventBatch {
            sessions: vec![mk("s1", base, "es"), mk("s2", base + 3_600_000, "ja")],
            ..Default::default()
        };
        let res = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(res.stored, 2);

        // Replay is a no-op — a session carries minutes of credit, so a
        // double-insert would inflate every downstream stat.
        assert_eq!(store.ingest("u1", batch).await.unwrap().stored, 0);

        let all = store.sessions("u1", None, base - 1, base + 10_000_000).await.unwrap();
        assert_eq!(all.len(), 2);
        assert!(all[0].started_at_ms <= all[1].started_at_ms, "ordered by start");

        // Language filter and the half-open window.
        let es = store.sessions("u1", Some("es"), base - 1, base + 10_000_000).await.unwrap();
        assert_eq!(es.len(), 1);
        assert_eq!(es[0].id, "s1");

        let excl = store.sessions("u1", None, base, base + 3_600_000).await.unwrap();
        assert_eq!(excl.len(), 1, "to_ms is exclusive, from_ms inclusive");
        assert_eq!(excl[0].id, "s1");

        // Another user sees none of it.
        assert!(store.sessions("u2", None, 0, i64::MAX).await.unwrap().is_empty());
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
            created_at_ms: 1_700_000_000_000,
        };
        let res = store
            .ingest("u1", EventBatch { sessions: vec![junk], ..Default::default() })
            .await
            .unwrap();

        // Counted, so the daemon acks and drops it from the outbox — refusing
        // it would wedge that client's queue forever.
        assert_eq!(res.stored, 1);
        assert!(store.sessions("u1", None, 0, i64::MAX).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn ingest_is_idempotent_and_assigns_monotonic_seq() {
        let store = InMemoryStore::default();
        let e = TokenEncounter::new("ja", "黙秘", None);
        let batch = EventBatch { encounters: vec![e.clone()], ..Default::default() };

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
        let r = ReviewEvent::new("es", "llevar", "to carry", Direction::Comprehension, 3);
        let batch = EventBatch { reviews: vec![r.clone()], ..Default::default() };

        let p1 = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(p1.stored, 1);
        let p2 = store.ingest("u1", batch).await.unwrap();
        assert_eq!(p2.stored, 0, "review ingest is idempotent on the client UUID");

        let (_encs, _acts, revs) = store.streams("u1", "es").await.unwrap();
        assert_eq!(revs.len(), 1);
        assert_eq!(revs[0].sense_key, "carry");
        let (_e2, _a2, revs2) = store.streams("u2", "es").await.unwrap();
        assert!(revs2.is_empty(), "u2 must not see u1's reviews");
    }

    // ── Settings decomposition (SV-16) ───────────────────────────────────────

    fn leaf(key: &str, value: &str, ty: &str, v: i64, ts: i64) -> Leaf {
        Leaf { key: key.into(), value: value.into(), value_type: ty.into(), version: v, updated_at_ms: ts }
    }

    #[test]
    fn flatten_and_reassemble_round_trip_an_object() {
        let v = serde_json::json!({ "enabled": true, "vaultPath": "Learning/Savi", "vaultFolderId": null });
        let leaves = flatten("audioSync", &v).unwrap();
        let keys: Vec<_> = leaves.iter().map(|(k, _, _)| k.as_str()).collect();
        assert!(keys.contains(&"audioSync.enabled"));
        assert!(keys.contains(&"audioSync.vaultPath"));
        assert!(keys.contains(&"audioSync.vaultFolderId"));
        let stored: Vec<Leaf> =
            leaves.iter().map(|(k, val, t)| leaf(k, val, t, 1, 1)).collect();
        assert_eq!(reassemble("audioSync", &stored), v, "leaves reassemble to the original object");
    }

    #[test]
    fn scalar_setting_round_trips_without_wrapping() {
        let v = serde_json::json!("hello");
        let leaves = flatten("greeting", &v).unwrap();
        assert_eq!(leaves.len(), 1);
        assert_eq!(leaves[0].0, "greeting", "a scalar keys exactly the top key");
        assert_eq!(reassemble("greeting", &[leaf("greeting", "hello", "string", 1, 1)]), v);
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
        let v = serde_json::json!({ "enabled": true, "vaultPath": "Learning/Savi", "vaultFolderId": null });
        let row = store.put_setting("u1", "audioSync", v.clone(), 100).await.unwrap();
        assert_eq!(row.value, v);
        assert_eq!(row.version, 1);
        assert_eq!(row.updated_at_ms, 100);
        // GET reassembles the identical object.
        let all = store.settings("u1").await.unwrap();
        assert_eq!(all["audioSync"].value, v);

        // A later write that drops a field removes that leaf; version bumps.
        let v2 = serde_json::json!({ "enabled": false });
        let row2 = store.put_setting("u1", "audioSync", v2.clone(), 200).await.unwrap();
        assert_eq!(row2.value, v2);
        assert_eq!(row2.version, 2);
        assert_eq!(store.settings("u1").await.unwrap()["audioSync"].value, v2);

        // A stale write is rejected atomically (returns the winner, no bump).
        let stale = store.put_setting("u1", "audioSync", serde_json::json!({ "enabled": true }), 150).await.unwrap();
        assert_eq!(stale.value, v2, "stale write must not apply");
        assert_eq!(stale.version, 2, "rejected write must not bump the version");
    }
}
