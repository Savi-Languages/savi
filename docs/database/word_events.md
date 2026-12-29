# Table: `word_events`

> New here? See the [concepts primer](../README.md).

> **DEPRECATED.** A second-generation log that put two different things in one stream: passive exposures *and* deliberate actions, both already reduced to a dictionary **lemma**. The restructure split it in two — passive exposures became [`token_encounters`](./token_encounters.md) (raw **surface** forms, Level 1) and deliberate evidence became [`learning_actions`](./learning_actions.md) — and made lemmatization a re-derivable Level-2 step. See the [primer](../README.md).

- **Lives in:** local SQLite (daemon) only
- **Defined in:** `crates/savi-daemon/src/store/migrations.rs` (SQLite, user_version 2)
- **Status:** **DEPRECATED** — superseded by [`token_encounters`](./token_encounters.md) (exposures, Level 1, surface-only) plus [`learning_actions`](./learning_actions.md) (deliberate/imported evidence, lemma-resolved). The table is still created by migration v2; the daemon no longer writes it on the new path.
- **Append-only / mutable:** append-only, immutable. Client-generated UUID `id`.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Client-generated UUIDv4 — idempotency key. |
| `kind` | TEXT | no | `WordEventKind` string: `heard`, `read`, `mined`, `flagged`, `anki_seed`, `marked_known`. Note it mixed *exposures* (`heard`/`read`) and *actions* in one enum — the split this table's successors undo. |
| `lang` | TEXT | no | BCP-47-ish code. |
| `lemma` | TEXT | no | Dictionary (**lemma**) form produced by the analyzer. Stored at write time here — the restructure instead makes lemmatization a re-derivable Level-2 step. |
| `pos` | TEXT | yes | Analyzer POS tag. |
| `source` | TEXT | yes | Provenance, e.g. `episode:<id>:line:<n>` or `anki:<deck>`. |
| `interval_days` | INTEGER | yes | Anki review interval in days; only meaningful for `anki_seed`. A mature card (`>= MATURE_INTERVAL_DAYS`, i.e. 21) counts as evidence the word is **Known**. |
| `occurred_at_ms` | INTEGER | no | When the evidence/exposure happened. |
| `created_at_ms` | INTEGER | no | When the row was authored. |
| `sync_status` | TEXT | no | Position in the *outbox* (the local queue of rows waiting to push to the cloud); `DEFAULT 'pending'`. |
| `sync_attempts` | INTEGER | no | How many times the outbox tried to push this row; `DEFAULT 0`. |
| `synced_at_ms` | INTEGER | yes | When the cloud acknowledged the push; NULL until synced. |

## Indexes

- `idx_word_events_lemma (lang, lemma, occurred_at_ms)` — served per-lemma bucket aggregation (`bucket_of`, `bucket_report`, `count_word_events`).
- `idx_word_events_outbox (sync_status, created_at_ms)` — served the outbox drain.

## Semantics

- **Why deprecated:** `word_events` stored lemma *and* mixed passive exposures with deliberate actions in one kind enum. The restructure separated concerns: exposures became non-lemmatized Level-1 [`token_encounters`](./token_encounters.md), deliberate/imported evidence became [`learning_actions`](./learning_actions.md), and lemma resolution moved to read-time Level-2 derivation (so improving an analyzer re-derives lemmas without mutating events).
- **Bucket rules (carried forward unchanged):** these are the same New/WordBox/Known buckets the current system uses (see the [primer](../README.md)). `New` = seen exactly once; `WordBox` (actively learning) = seen 2+ times, or flagged/mined, or a young/suspended Anki card; `Known` (hidden from study reports) = a mature Anki card or `marked_known`. The latest explicit evidence wins, so a later flag can demote a Known word back to WordBox. The same `classify` rule now runs over the two successor streams.
- **Status of writes:** migration v2 still creates the table and the legacy `insert_word_event` / `bucket_of` / `bucket_report` methods remain for old data, but the active capture and projection paths use the new tables.

## Related

- Replacements: [`token_encounters`](./token_encounters.md) (exposures), [`learning_actions`](./learning_actions.md) (deliberate evidence)
- Also deprecated: [`events`](./events.md)
