# target_mines

Daemon SQLite only; migration `PRAGMA user_version = 10`, in `crates/savi-daemon/src/store/migrations.rs`. Durable local mining/export state, separate from the append-only learning stream.

| Column | Type | Purpose |
| --- | --- | --- |
| id | TEXT PRIMARY KEY | UUIDv5 of account/language/platform episode/actual cue start/lemma. |
| account | TEXT NOT NULL | Owner subject; reads and export updates are account-scoped. |
| payload | TEXT NOT NULL | JSON artifact: source, episode, cue start, text, surface, lemma, reading/gloss, optional relative media names. |
| anki_note_id | INTEGER | Reconciled Anki note ID; null before export. |
| created_at_ms | INTEGER NOT NULL | Local collection time. |

Insertion and its corresponding Mined action share one transaction. Replays do not append actions. Only export status is subsequently mutable. Media lives locally under the library's `.target-mine/` directory with generated filenames. No JWT or cloud credential is stored. Normal learning-action sync supplies the cloud review path; this artifact table is not synced. See [mining endpoint](../daemon-api/post-targets-mine.md).
