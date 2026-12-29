use super::*;

/// Shared by migrations 6 and 7 — see the note in `migrate` about the
/// SV-20/SV-21 `user_version` collision. `IF NOT EXISTS` throughout, so
/// applying it twice is a no-op.
const ENGAGEMENT_SESSIONS_DDL: &str =
    "CREATE TABLE IF NOT EXISTS engagement_sessions (
    id             TEXT PRIMARY KEY,
    kind           TEXT NOT NULL,
    lang           TEXT NOT NULL,
    source         TEXT,
    engaged_ms     INTEGER NOT NULL,
    started_at_ms  INTEGER NOT NULL,
    ended_at_ms    INTEGER NOT NULL,
    tz_offset_min  INTEGER NOT NULL DEFAULT 0,
    speaking_ms        INTEGER,
    spoken_token_count INTEGER,
    gloss_mode         TEXT,
    created_at_ms  INTEGER NOT NULL,
    sync_status    TEXT NOT NULL DEFAULT 'pending',
    sync_attempts  INTEGER NOT NULL DEFAULT 0,
    synced_at_ms   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_engagement_sessions_lang
    ON engagement_sessions (lang, started_at_ms);
CREATE INDEX IF NOT EXISTS idx_engagement_sessions_outbox
    ON engagement_sessions (sync_status, created_at_ms);";

/// Does `table` already have `column`? SQLite has no `ADD COLUMN IF NOT
/// EXISTS`, and a duplicate add is a hard error.
pub(super) fn column_exists(
    conn: &Connection,
    table: &str,
    column: &str,
) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

impl EventStore {
    pub(super) fn migrate(conn: &Connection) -> rusqlite::Result<()> {
        let version: i64 =
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS events (
                    id            TEXT PRIMARY KEY,
                    kind          TEXT NOT NULL,
                    source_app    TEXT,
                    lang          TEXT,
                    text          TEXT NOT NULL,
                    heard_at_ms   INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    sync_status   TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms  INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_events_outbox
                    ON events (sync_status, created_at_ms);
                PRAGMA user_version = 1;",
            )?;
        }
        if version < 2 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS word_events (
                    id             TEXT PRIMARY KEY,
                    kind           TEXT NOT NULL,
                    lang           TEXT NOT NULL,
                    lemma          TEXT NOT NULL,
                    pos            TEXT,
                    source         TEXT,
                    interval_days  INTEGER,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_word_events_lemma
                    ON word_events (lang, lemma, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_word_events_outbox
                    ON word_events (sync_status, created_at_ms);
                PRAGMA user_version = 2;",
            )?;
        }
        if version < 3 {
            // Restructure 2026-06: the Level-1/Level-2 split. Raw surface
            // encounters (Level 1, lemmatized only at Level 2 in the cloud) and
            // deliberate lemma-resolved actions become separate append-only
            // source streams, each pushed to the cloud (push-only — no cursor).
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS token_encounters (
                    id             TEXT PRIMARY KEY,
                    lang           TEXT NOT NULL,
                    surface        TEXT NOT NULL,
                    reading        TEXT,
                    pos            TEXT,
                    source         TEXT,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_token_encounters_lang
                    ON token_encounters (lang, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_token_encounters_outbox
                    ON token_encounters (sync_status, created_at_ms);

                CREATE TABLE IF NOT EXISTS learning_actions (
                    id             TEXT PRIMARY KEY,
                    kind           TEXT NOT NULL,
                    lang           TEXT NOT NULL,
                    lemma          TEXT NOT NULL,
                    pos            TEXT,
                    source         TEXT,
                    interval_days  INTEGER,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_learning_actions_lemma
                    ON learning_actions (lang, lemma, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_learning_actions_outbox
                    ON learning_actions (sync_status, created_at_ms);
                PRAGMA user_version = 3;",
            )?;
        }
        if version < 4 {
            // Gloss labeling (SV-12/13 watching UX): whether an inline gloss
            // was displayed for the token at encounter time. Aided vs bare
            // exposure is a Level-2 signal; historical rows default to bare.
            conn.execute_batch(
                "ALTER TABLE token_encounters
                    ADD COLUMN glossed INTEGER NOT NULL DEFAULT 0;
                PRAGMA user_version = 4;",
            )?;
        }
        if version < 5 {
            // The boolean grew into a three-way context: bare (unaided —
            // retrieval opportunity) / glossed (inline label shown — passive)
            // / hover_glossed (revealed on demand — active lookup). Backfill
            // the short-lived boolean, then drop it.
            conn.execute_batch(
                "ALTER TABLE token_encounters
                    ADD COLUMN encounter_context TEXT NOT NULL DEFAULT 'bare';
                UPDATE token_encounters SET encounter_context = 'glossed' \
                 WHERE glossed = 1;
                ALTER TABLE token_encounters DROP COLUMN glossed;
                PRAGMA user_version = 5;",
            )?;
        }
        if version < 6 {
            // SV-21: engaged learning time — the third source stream. Neither
            // table above can express duration: an encounter is an instant, and
            // attentive listening that turns up no new vocabulary writes
            // nothing at all. All instants are epoch ms (UTC); `tz_offset_min`
            // is the device's offset AT CAPTURE TIME so a later move to another
            // timezone can't retroactively re-bucket past days.
            conn.execute_batch(ENGAGEMENT_SESSIONS_DDL)?;
            conn.execute_batch("PRAGMA user_version = 6;")?;
        }
        if version < 7 {
            // SV-20: persist the translation label that was on screen for
            // glossed/hover-glossed tokens. Links a target-language word to the
            // known-language sense the user actually saw — the review scheduler
            // keys sense pairs off it. NULL for bare encounters and all prior
            // history.
            //
            // SV-20 originally shipped this AS user_version 6, which SV-21's
            // engagement_sessions also claimed — the two branches were
            // developed in parallel and never saw each other. The collision is
            // resolved in favour of SV-21's numbering (its branch was pushed
            // first and may already have been run), so this step moved to 7.
            //
            // Which means a machine that ran the SV-20 build sits at 6 with the
            // gloss column and NO engagement_sessions table. Both steps are
            // therefore re-asserted defensively rather than assumed: the table
            // creation is `IF NOT EXISTS`, and the column is added only when
            // absent (`ALTER TABLE ADD COLUMN` errors on a duplicate).
            conn.execute_batch(ENGAGEMENT_SESSIONS_DDL)?;
            if !column_exists(conn, "token_encounters", "gloss")? {
                conn.execute_batch(
                    "ALTER TABLE token_encounters ADD COLUMN gloss TEXT;",
                )?;
            }
            conn.execute_batch("PRAGMA user_version = 7;")?;
        }
        if version < 8 {
            // SV-30 measured WPM: speech-exposure stats on engagement sessions
            // (overlap-merged speech ms + raw token count + the session's gloss
            // mode). Nullable — history and stat-less emitters read as "no
            // datum", never as zero WPM. Fresh DBs get the columns from the
            // DDL above; the guards keep the replay idempotent for them.
            for (column, ty) in [
                ("speaking_ms", "INTEGER"),
                ("spoken_token_count", "INTEGER"),
                ("gloss_mode", "TEXT"),
            ] {
                if !column_exists(conn, "engagement_sessions", column)? {
                    conn.execute_batch(&format!(
                        "ALTER TABLE engagement_sessions ADD COLUMN {column} \
                             {ty};"
                    ))?;
                }
            }
            conn.execute_batch("PRAGMA user_version = 8;")?;
        }
        if version < 9 {
            // How long a revealed hover label was actually READ (2026-08-18).
            //
            // Nullable, never backfilled: NULL means "no qualifying dwell
            // claimed", which is the honest reading of every pre-existing row
            // — the log mixes deliberate lookups with cursors crossing the
            // subtitle, and nothing recorded can tell them apart after the
            // fact. Level 2 keeps NULL rows on their original treatment, so
            // this migration changes the meaning of exactly zero history.
            if !column_exists(conn, "token_encounters", "hover_dwell_ms")? {
                conn.execute_batch(
                    "ALTER TABLE token_encounters ADD COLUMN hover_dwell_ms \
                         INTEGER;",
                )?;
            }
            conn.execute_batch("PRAGMA user_version = 9;")?;
        }
        if version < 10 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS target_mines (
                id TEXT PRIMARY KEY, account TEXT NOT NULL, payload TEXT NOT \
                 NULL,
                anki_note_id INTEGER, created_at_ms INTEGER NOT NULL
            ); PRAGMA user_version = 10;",
            )?;
        }
        if version < 11 {
            // Older rows have no reliable owner. Leave them local.
            let tx = conn.unchecked_transaction()?;
            for table in [
                "token_encounters",
                "learning_actions",
                "engagement_sessions",
            ] {
                if !column_exists(&tx, table, "outbox_owner")? {
                    tx.execute_batch(&format!(
                        "ALTER TABLE {table} ADD COLUMN outbox_owner TEXT;"
                    ))?;
                }
                // A downgraded shell selects every 'pending' row without
                // checking owners. Keep this queue invisible to that reader.
                tx.execute_batch(&format!(
                    "UPDATE {table} SET sync_status='queued' \
                     WHERE sync_status='pending';"
                ))?;
                tx.execute_batch(&format!(
                    "CREATE INDEX IF NOT EXISTS idx_{table}_owner \
                     ON {table}(outbox_owner, sync_status, created_at_ms);"
                ))?;
            }
            tx.execute_batch("PRAGMA user_version = 11;")?;
            tx.commit()?;
        }
        Ok(())
    }
}
