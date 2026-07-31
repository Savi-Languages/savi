# `lemma_state` / `lemma_state_cursor`

> New here? See the [concepts primer](../README.md).

> The **materialised Level-2 projection** (SV-26): one row per lemma holding its complete folded state, plus a per-`(user, lang)` cursor saying how far the event log has been folded.

- **Surface:** cloud (savi-cloud) — Postgres
- **Migration:** `crates/savi-cloud/migrations/0014_lemma_state.sql`
- **Slicing / reassembly:** `crates/savi-cloud/src/lemma_state.rs`

## These are a cache, not a source of truth

Hard constraint #3 binds here: **Level 2 is computed, never synced.** Both tables are derivable from the append-only log, safe to `TRUNCATE`, and lose nothing but speed when dropped. If they ever disagree with the log, **the log wins**.

Nothing in them is user data. They hold no review progress — graded reviews are `review_events`, which are append-only and already synced.

## Why one row per lemma

Every field of the folded projection is per-lemma once decomposed:

| Projection field | Keyed by | Column |
| --- | --- | --- |
| `Deck::cards` | `(lemma, direction)` | `cards` (JSONB, direction → `LemmaCards`) |
| `Deck::surface_case` | `lemma` | `surface_upper` / `surface_total` |
| `Deck::encountered_as` | `lemma` | `encountered_as` (JSONB) |
| `Deck::review_day_words` | `(day, lemma)` | `review_days` (JSONB) |
| `LemmaAgg` | `lemma` | `agg` (JSONB) |

So the table name is literal — nothing in the projection is deck-level **except** the watermark, which is why that lives on `lemma_state_cursor` rather than being duplicated onto every lemma row (where advancing it would become a full-table write).

Collection-valued parts are JSONB rather than child tables: they are read and written whole, always for one lemma at a time, and never queried inside.

## `lemma_state_cursor`

| Column | Notes |
| --- | --- |
| `folded_through_seq` | Highest event `seq` folded in; the delta fold asks the store for everything above it. |
| `folded_rows` | Events folded in. Cross-checked against the store's total to catch a row the `seq` scan could never see — `seq` comes from `nextval` at INSERT time, but a **lower-seq transaction can COMMIT after a higher one**, and gap detection can't help because `events_seq` is global across users, so one user's seqs are legitimately sparse. |
| `max_occurred_at_ms` | Latest instant folded in. A batch containing anything earlier breaks the delta fold's precondition (FSRS is path-dependent) and forces a rebuild. |
| `projection_version` | See below. |

## `projection_version` — the price of materialising Level 2

Bump it when **any input to the fold changes meaning**: the analyzer or its lemmatization table, `DepthWeights`, the FSRS weights, `MATURE_STABILITY_DAYS`, or the stopword list. Rows stamped with an older version are ignored and re-folded.

This is a real trade, not a formality. Today a projection change re-derives for free — un-stopwording nine words (v0.16.0) fixed every affected lemma with no migration, because Level 2 is recomputed at read time. A stored fold would silently keep the old answer. The version check turns *silently stale* into *rebuilt*.

## Related

- [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md), [`review_events`](./review_events.md) — the streams this is folded from
- [`events_seq`](./events_seq.md) — the shared sequence `folded_through_seq` tracks
- `crates/savi-cloud/src/deck_cache.rs` — the in-memory tier in front of this, and the delta fold's guards
