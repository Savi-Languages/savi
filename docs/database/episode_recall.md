# episode_recall

Cloud PostgreSQL stores the first view and first answers for each account
and transcript revision. [Migration 0045](../../crates/savi-cloud/migrations/0045_episode_recall.sql)
creates the table and enables row-level security.

| Column | Type | Meaning |
| --- | --- | --- |
| `user_id` | `TEXT` | Account from the authenticated request. |
| `version_key` | `TEXT` | Digest of the episode and transcript revision. |
| `slot` | `SMALLINT` | 0 for the baseline and 1–10 for answers. |
| `record` | `TEXT` | JSON mark with slot, timestamps, samples and result. |

All columns are required. The primary key is `(user_id, version_key, slot)`.
A check constraint limits `slot` to 0–10. The
[episode recall handler](../cloud-api/post-episode-recall-key.md) validates
the baseline, sample count and answer order before writing. The mark holds
numeric cue indices and estimates, timestamps and nullable results. It
contains no subtitle text, title, path or recording.

The [PostgreSQL store](../../crates/savi-cloud/src/store/pg/postgres_preferences.rs)
uses `INSERT … ON CONFLICT DO NOTHING` and reads back the account's rows
for that version in slot order. A retry or competing device receives the
original value for an occupied slot. A new revision has its own baseline.
