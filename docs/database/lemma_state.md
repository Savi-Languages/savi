# `lemma_state` / `lemma_state_cursor`

> New here? See the [concepts primer](../README.md).

> The **materialised Level-2 projection** (SV-26): one row per lemma holding its complete folded state, plus a per-`(user, lang)` cursor saying how far the event log has been folded.

- **Surface:** cloud (savi-cloud) — Postgres
- **Migrations:** `0014_lemma_state.sql` (original), `0015_lemma_state_normalized.sql` (replaced its JSONB columns with the child tables below), `0016_lemma_state_bucket_entries.sql` (bucket-entry instants), `0017_lemma_form_multiple_lines.sql` (`lemma_form`'s key moves to `position`), `0033_lemma_scene_lapse.sql` (the per-scene tap cap)
- **Slicing / reassembly:** `crates/savi-cloud/src/lemma_state.rs`

## These are a cache, not a source of truth

Hard constraint #3 binds here: **Level 2 is computed, never synced.** Both tables are derivable from the append-only log, safe to `TRUNCATE`, and lose nothing but speed when dropped. If they ever disagree with the log, **the log wins**.

Nothing in them is user data. They hold no review progress — graded reviews are `review_events`, which are append-only and already synced.

## Why one row per lemma

Every field of the folded projection is per-lemma once decomposed — so the table name is literal. Nothing is deck-level **except** the watermark, which is why that lives on `lemma_state_cursor` rather than being duplicated onto every lemma row (where advancing it would become a full-table write).

Collections are stored at their own natural grain in child tables, **not as JSON**. An earlier revision (migration 0014) used JSONB for `cards`, `encountered_as`, `review_days` and `agg`; 0015 replaced it. JSON put a schema the database cannot check inside columns it cannot index: a field rename becomes a silent deserialization failure at read time instead of a migration, and querying anything inside means a JSON path expression rather than a column.

| Table | Grain | Holds |
| --- | --- | --- |
| `lemma_state` | `(user, lang, lemma)` | Scalars: the proper-noun counters (`Deck::surface_case`), the `LemmaAgg` scalars, and the **bucket-entry instants** below. |
| `lemma_sense_state` | `+ (direction, sense_key)` | The FSRS cards — stability, difficulty, anchor, reviews, per-sense exposure, label. This is the grain FSRS actually schedules at. |
| `lemma_form` | `+ position` | Forms met and the lines they were met in — up to 3 lines per surface, 8 refs per lemma (`Deck::encountered_as`). `position` preserves the fold's order: grouped by surface, most-recently-met form first. |
| `lemma_exposure_day` | `+ day` | Distinct UTC days with an exposure. |
| `lemma_review_day` | `+ day` | Distinct UTC days graded on (`Deck::review_day_words`). |
| `lemma_scene_lapse` | `+ scene_id` | Scenes in which a tap has already lapsed this lemma (`Deck::scene_lapses`) — SV-10's one-lapse-per-scene cap. Without it a restored deck forgot the cap, and the next tap in the same scene lapsed the word again, so warm and cold instances disagreed. |

Three modelling notes worth keeping:

- **The day tables store sets, not counts.** Reads only want `exposure_days.len()`, but folding a batch forward has to know whether a day is *already* present — a count can't answer that.
- **Exposure days and review days are separate tables.** One is passive contact, the other deliberate review; conflating them would inflate measured throughput.
- **Nullable means absent, not zero.** `first_seen_ms`, `latest_known_at` and `latest_box_at` are `Option` in Rust, and `0` would classify as an instant at the epoch rather than "no evidence yet".

Writes replace a `(user, lang)` slice wholesale in one transaction, batched with `UNNEST` — one statement per table however many lemmas there are, rather than thousands of round trips. The cursor is written **last**, so a crash mid-write leaves no cursor and the next read simply re-folds.

Reads issue those six queries **concurrently** and stitch by lemma in memory. They are independent — all keyed `(user_id, lang)`, none reading another's output — and running them in sequence cost five round trips *and* confined the transfer to one TCP stream, which on a high-latency path is window-limited: a 3,225-lemma restore measured 13s on a good link and 131s on a bad one.

## Bucket-entry instants (migration 0016)

Three nullable `BIGINT` columns on `lemma_state` record **when** a lemma reached the state it is in — not just what that state is.

| Column | Holds |
| --- | --- |
| `bucket_since_ms` | When `vocab::classify` last changed its answer for this lemma — the vocab half of the bucket rule. |
| `mature_since_ms` | When the lemma became comprehension-mature, if it is now. |
| `de_matured_at_ms` | When it **stopped** being mature, if it was and no longer is. |

The last two are mutually exclusive, and both `NULL` until a lemma first matures.

They exist because [`GET /v2/words/{lang}/distribution`](../cloud-api/get-words-lang-distribution.md) answers "words gained in the last *N* days", and current state cannot answer a question about the past. That row used to replay the **entire event history** at each of four past cutoffs — 41,333 events, ~23s, uncached, on every request. A bucket transition is knowable only during the fold that produces it, so it is folded once and stored; every window then becomes a comparison, and any window works rather than four hardcoded ones.

The trade this makes explicit: gains stop being freely re-derivable at read time, so a change to the bucket rules needs a `projection_version` bump and a rebuild rather than just taking effect. **No backfill is possible** — rows written before 0016 have no answer to backfill *from*, which is exactly why the version moved to 3.

## Several lines per form (migration 0017)

`lemma_form`'s primary key was `(user_id, lang, lemma, surface)`, which encoded the fold's old retention rule — one slot per distinct surface — into the schema. That made rotation impossible for the common case: a word only ever met as `mía` had exactly one candidate sentence, so no amount of per-view rotation could vary what its card showed. The fold now keeps up to 3 lines per surface, so several rows share a surface and the key moved to `position`, which was always the real identity.

**No data change and no `DELETE`.** Existing rows already satisfy the new key (`position` is unique per lemma by construction). The migration finds the old constraint by **column set** via `pg_constraint` — 0015 declared it inline, so its name is server-generated — drops it, and re-adds under an explicit name. If the migration must be retried before [its ledger entry](./schema_migrations.md) is written, the surviving key no longer matches the old column set.

**Invalidation is a `projection_version` bump, never a `DELETE` of `lemma_form` rows.** This is the subtle case: rows folded under the old rule are not *wrong*, they are **thin** — one line per form, nothing for the rotation to walk — and thin is invisible. The torn-state guard checks `lemma_state` emptiness only, so nothing else would notice, and every restored deck would quietly serve a card that never rotates. Deleting the form rows instead would be worse: an empty child table beside a live cursor restores a deck with an empty `encountered_as`, re-folds nothing, and every card loses its context entirely.

Deploy order is safe in both directions. `migrate()` runs before the router is built, under an advisory lock, so no revision can serve the new retention rule against the old key; and an old revision serving *after* the migration is fine too, since one row per surface still satisfies the new key.

## `lemma_state_cursor`

| Column | Notes |
| --- | --- |
| `folded_through_seq` | Highest event `seq` folded in; the delta fold asks the store for everything above it. |
| `folded_rows` | Events folded in. Cross-checked against the store's total to catch a row the `seq` scan could never see — `seq` comes from `nextval` at INSERT time, but a **lower-seq transaction can COMMIT after a higher one**, and gap detection can't help because `events_seq` is global across users, so one user's seqs are legitimately sparse. Also the load-bearing half of the warm read's revalidation: `Store::event_watermark` asks the log for `(max seq, total rows)` in one round trip, and an unchanged pair means the cached fold is still current without fetching a single event. |
| `max_occurred_at_ms` | Latest instant folded in. A batch containing anything earlier breaks the delta fold's precondition (FSRS is path-dependent) and forces a rebuild. |
| `projection_version` | See below. |

## `projection_version` — the price of materialising Level 2

Bump it when **any input to the fold changes meaning**: the analyzer or its lemmatization table, `DepthWeights`, the FSRS weights, `MATURE_STABILITY_DAYS`, or the stopword list. Rows stamped with an older version are ignored and re-folded.

Currently **7**. History: 1 → the original JSONB shape; 2 → migration 0015's relational columns; 3 → migration 0016's bucket-entry instants, which older rows cannot supply at all (a restored projection without them reports every gain as zero — silent wrongness, which is precisely what this version converts into a rebuild); 4 → the ES lemmatization fix, which changes the **lemma** every row is keyed by; 5 → migration 0017's several-lines-per-form retention, where older rows are thin rather than wrong (see above); 6 → target feedback, where `target_dismissed_known` became known-word evidence in the vocab fold; 7 → migration 0033's per-scene tap cap, which older rows do not carry, so a restore let one scene lapse a word twice.

This is a real trade, not a formality. Today a projection change re-derives for free — un-stopwording nine words (v0.16.0) fixed every affected lemma with no migration, because Level 2 is recomputed at read time. A stored fold would silently keep the old answer. The version check turns *silently stale* into *rebuilt*.

## Related

- [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md), [`review_events`](./review_events.md) — the streams this is folded from
- [`events_seq`](./events_seq.md) — the shared sequence `folded_through_seq` tracks
- `crates/savi-cloud/src/deck_cache.rs` — the in-memory tier in front of this, and the delta fold's guards

## Concurrent publication and restore

[Snapshot restore](../../crates/savi-cloud/src/store/pg/postgres_snapshot_read.rs)
reads the cursor and all components in one read-only REPEATABLE READ
transaction. [Publication](../../crates/savi-cloud/src/store/pg/postgres_snapshot_write.rs)
uses a per-user/language transaction
advisory lock and rejects stale or incomparable cursor metadata before replacing
rows. See [egress controls](../operations/egress-controls.md) for the ordering safeguards,
connection budget and isolated concurrency tests. No schema change is required.
