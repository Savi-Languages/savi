# SV-40 / SV-26 handoff

Written 2026-08-01, **updated the same day** after the three tasks in §2 were
worked through. Branch `sv-40` in **both** repos, version **0.40.0**.
Production is still **0.33.1** — none of this is live.

- `savi-sv40/` — cloud + core (this repo)
- `asbplayer-sv40/` — the extension fork

180 savi-core + 220 savi-cloud + 289 extension tests green;
`cargo check -p savi-cloud --features postgres --tests` clean; the live
`tests/postgres.rs` suite 7/7 against the real database.

## Status of the three tasks

| Task | Outcome |
| --- | --- |
| 1 — cache + single-flight the distribution | **Done** (`read_cache.rs`). Keyed `(user, lang, cutoffs)`, stamped with the fold's `(folded_through_seq, folded_rows)` rather than a TTL, so a hit is exact and an ingest is a miss. |
| 2 — bucket-entry timestamps | **Done** (migration 0016, `PROJECTION_VERSION` 3). The full-log fetch is gone; `build_distribution` is no longer `async`. |
| 3 — pre-parse the lemmatization table | **Not done, deliberately.** The premise was wrong — see below. |

**Task 3's premise did not survive measurement.** The table builds in **~96ms**,
in both profiles (`cargo run --release -p savi-core --example table_build`), not
the seconds inferred from "first delta after a restart 11.9s vs 1.5-1.8s later".
That gap was the **`lemma_state` restore, counted twice**: `projections()` set
one `Instant` before the restore and both the restore line and the delta line
printed `started.elapsed()`, so the delta line reported restore + delta. It
reconciles exactly with this document's own numbers (§4: restore 10-12s, delta
1.5-1.9s). Each line now reports its own stage plus a total.

That is §7's lesson landing on §7's author, one section further down the same
page. **Two log lines sharing a clock is a measurement bug**, and it cost a
queued task.

**One correction to Task 2's design table below.** Entry timestamps do NOT match
the prefix fold exactly. A lemma that entered a bucket, left, and re-entered
*inside* the window start's reach disagrees: prefix says "same bucket then and
now, no gain", entry says "entered 10 days ago, gained". It needs a demotion
straddling the cutoff, so it cannot happen to a word that has only moved
forwards — and the entry reading arguably matches the endpoint's stated meaning
better. Documented on `review::bucket_standings` rather than papered over.

**The delta path's ordering guard now covers ACTIONS too.** It did not need to
before: the vocab accumulators were pure max/min/count/set, genuinely order-free.
`bucket_since_ms` is a transition and transitions are not, so a backdated
`marked_known` from a catching-up device would be misdated. Pinned by
`a_backdated_action_folded_late_misdates_the_entry` (core, asserts the
divergence) and `a_backdated_action_forces_a_rebuild_rather_than_a_misdated_entry`
(endpoint, asserts the guard fires).

---

## 1. What shipped, and what it was for

The original bug (**SV-40**): `saber` read 100% recall while `sabía` stayed
glossed. The extension keyed its known-word set by lowercased **surface**, the
cloud keys proficiency by **lemma**, so no conjugation ever matched. Fixed by
moving the decision server-side to `POST /v2/gloss`, which lemmatizes, decides,
and translates in one call per subtitle line.

**That fix is validated on real data** — the founder confirmed the unglossed
lines are ones he genuinely understands. It works.

Everything after that is **SV-26**, the performance work the per-line endpoint
forced:

- In-memory projection cache (`deck_cache.rs`), per `(user, lang)`, TTL 60s.
- Delta fold — `Deck::fold_more` + `vocab::aggregate_into` — behind two guards
  (ordering, completeness). See §5.
- `lemma_state` + 4 child tables + `lemma_state_cursor`: the fold persisted, so
  a cold start restores instead of replaying. Migrations `0014`/`0015`.
- `report`/`buckets`/`words/list`/distribution-**banding** read the shared fold.
- Engagement stats group in SQL rather than transferring every session row.
- Single-flight on `projections()` so concurrent readers share one fold.

---

## 2. The three tasks, in priority order

*(Kept as written, for the reasoning. See the status table above for what
actually happened to each.)*

### Task 1 — deduplicate and cache the distribution gains fetch

**This is the whole problem right now.** Measured on the founder's machine:

```
savi: distribution es — gains fetched 41333 events (22.8s) — UNCACHED
savi: projections es — delta: no new events (1.9s)
savi: distribution es — gains fetched 41333 events (27.4s) — UNCACHED
```

Every Words tab load costs **40-60 seconds**, essentially all of it here. Two
things are wrong:

1. **It's uncached.** `get_words_distribution`'s gains row ("words gained in the
   last 1/7/30/90 days") re-classifies every lemma at four **past cutoffs**,
   which current state cannot answer, so it calls `store.streams()` for the
   whole log on every request.
2. **It runs twice per load.** The Words tab issues two concurrent
   `/v2/words/{lang}/distribution` requests. The single-flight lock added in
   0.39.6 guards `projections()` only — it never covered this path. The two
   overlap and compete for bandwidth and the 5-connection pool, which is why one
   reports 22s and the other 34s.

**Suggested fix:** short-TTL cache of the distribution response keyed
`(user, lang, gains windows)`, plus single-flight so the second concurrent
request waits and reuses. Gains are day-scale numbers; 60s of staleness is
invisible. Reuse the `builder_lock` pattern in `deck_cache.rs`.

Expect this to take the tab from ~25s to a couple of seconds. It is a stopgap —
Task 2 subsumes it.

### Task 2 — bucket-entry timestamps (retire the prefix folds)

The proper fix, and the last full-log fetch in the read path.

Record **when a lemma enters a bucket** during the fold. Gains then become an
indexed count over *any* window (`WHERE entered_known_at BETWEEN …`) instead of
four prefix folds — and it works for arbitrary windows, not just the hardcoded
four.

This was checked against the current semantics and **matches exactly**:

| Scenario | Prefix fold says | Transition timestamps say |
| --- | --- | --- |
| Became Known 10d ago | gained | ✓ gained |
| Known since 60d, unchanged | not gained | ✓ not gained |
| Known 60d ago, demoted, re-promoted 10d ago | gained | ✓ gained (latest entry in window) |

The endpoint's own test is named `gains_report_bucket_ENTRIES_across_every_window`
— entries are literally what it means.

**Cost to be honest about:** it gives up free read-time re-derivation. Today
changing the analyzer re-derives every lemma with no migration (un-stopwording
nine words in v0.16.0 did exactly that). Materialised transitions need a
`PROJECTION_VERSION` bump and rebuild. That mechanism exists and works.

Natural home: extra columns on `lemma_state`, computed in the fold by comparing
`classify()` before and after applying a batch.

### Task 3 — pre-parse the lemmatization table

The founder's idea, and correct. `crates/savi-core/data/lemmatization-es.txt` is
~497k lines, `include_str!`'d and parsed into hashmaps (plus ambiguity
resolution) on **first analyzer use in every process**. Measured indirectly: the
first delta after a restart took 11.9s versus 1.5-1.8s for later ones with the
same query shape — that gap is the table build.

Precompute at build time (`build.rs` → compact binary → `include_bytes!`, or an
`fst`/perfect-hash map). Every Cloud Run cold start pays this today.

Lowest priority of the three: it is a **one-time few-second** cost, against
40-60s **per load** in Task 1.

---

## 3. Environment gotchas that cost real time

**The live Postgres suites.**

```
set -a && . crates/savi-cloud/.env && set +a   # .env lives in the MAIN checkout
cargo test -p savi-cloud --features postgres --test postgres -- --nocapture
```

- `tests/postgres.rs` gates on `DATABASE_URL` **only** — this one runs.
- `tests/postgres_e2e.rs` **also** requires `SUPABASE_JWT_URL`, which this
  deployment does not set (it uses JWKS/ES256). **It always skips.** A skipped
  test returns early and still reports `ok` — the `skipping` lines on stderr are
  the only tell. A `SUM(bigint)`→NUMERIC decode panic reached the founder because
  I "had a test" that never ran. **Put live coverage in `postgres.rs`.**

**`cargo check -p savi-cloud --features postgres` belongs in your loop.**
`PgStore` is behind that feature and off by default, so the default suite can be
fully green while the deployed build does not compile. This happened.

**Supabase pooler limits.** `pool_size: 15` total across *every* process on that
URL. sqlx defaults to 10; the pool is now capped at 5. Running tests while the
dev cloud is up can still exhaust it — `(EMAXCONNSESSION)` surfaces as an
unrelated-looking 500 on whichever request loses. A process started before a pool
change keeps its old limit until restarted.

**Link speed dominates everything.** `cargo test --features postgres --test
db_speed -- --nocapture` reports fixed cost, ms/row, KB/s. Two networks, same
database, no code change:

```
  ~3 s fixed,  ~9 KB/s   → a 40k-row history takes ~7 MINUTES
 297 ms fixed, ~112 KB/s → the same history takes ~42 s
```

That 12× was the entire difference between "Words hangs forever" and "Words
loads". **Measure the link before theorising about queries.**

**`grep` silently returns nothing in `asbplayer-sv40/`.** `wc`, `git show` and
the Read tool work. Never trust a negative grep there.

**Disk fills up.** `savi/target` is ~14G; a fresh worktree build adds ~2-8G. It
hit 100% twice, badly enough that tool output could not be written.

---

## 4. Current shape of the data (founder's real deck)

- ~41,300 encounters for one `(user, lang)` — poll-burst duplicates **already
  cleaned**, so this is the real size.
- 3,135 lemmas in the projection.
- Restore from `lemma_state` ≈ 10-12s (it transfers thousands of rows across
  five tables — it is 17× better than folding, **not** a row lookup).
- Full fold ≈ 209s. Delta with a few dozen events ≈ 1.5-1.9s.

---

## 5. Invariants worth not breaking

- **The delta fold's two guards.** Ordering (FSRS is path-dependent; a backdated
  batch forces a rebuild) and completeness (row-count cross-check, because a
  lower-`seq` transaction can commit after a higher one and be skipped forever).
  `review::delta_fold_tests` pins both the equivalence *and* the divergence.
- **`lemma_state` is a cache.** Droppable, rebuildable, log wins on disagreement.
  A cursor claiming folded events with **no** rows is torn state and re-folds —
  serving it would fold onto an empty deck while the completeness guard passed.
- **Migrations must be idempotent-safe.** There is now a `schema_migrations`
  ledger, but every file still uses `IF NOT EXISTS`. An early `0015` opened with
  `DROP TABLE lemma_state` and wiped the cache on every startup.
- **Gloss skip reasons log counts, never words.** The candidates are the line's
  content words; logging them reconstructs viewing history (constraint #2).
  `skipSummary` is tested for exactly this.
- **`persist()` is fire-and-forget.** Awaiting it made every cold read wait for
  the whole write. Note this makes persistence eventually consistent.

---

## 6. Known-open

**Still open, and now the top of the list:**

- **The `lemma_state` restore is the cold read.** ~10-12s, thousands of rows
  across five tables. With the gains fetch gone it is the single most expensive
  thing left in the read path — and it was never 11.9s of analyzer, whatever
  the old delta line said.
- **Nothing has been verified against the founder's real deck.** Every number
  here is from tests and the previous session's logs. The Words tab should now
  be seconds rather than 40-60s, and the first read after deploy pays one full
  fold (~209s) because `PROJECTION_VERSION` moved to 3. Worth watching the logs
  for that one fold, then confirming the gains rows still read correctly.

**Pre-existing:**

- **axum cancels the handler on client disconnect.** A fold that outlives the
  UI's patience never persists — at 42s you are inside the timeout now, but one
  bad network away from a cache that can never populate. Fix: detached
  `tokio::spawn` for fold+persist, request returns "warming up".
- **~30s of local test latency is unexplained.** The migration ledger removed
  ~24s of a 54s run; the remaining ~30s is not migrations and `connect()` looks
  unremarkable. Do not assume it is fixed.
- **Gloss hardcodes track 0.** Hover glossing has no track gate, so a subtitle in
  another slot gives working hover and dead inline labels. Pre-existing, now
  logged rather than silent.
- **`POST /v2/events/heard` is per-line** from `packages/ui` (Drive playback).
  The extension's encounters batch through the daemon outbox instead.

---

## 7. How I kept getting this wrong

Worth reading before starting.

**I repeatedly reasoned to a cause instead of measuring to one**, and was wrong
almost every time. In order: I blamed the query plan (plans were identical), the
double fetch (real but ~2× on a 7-minute problem), and `migrate()` (45% of it).
The actual causes were a 9 KB/s link and an uncached full-log fetch — both found
in two runs once I stopped theorising. **Measure first. Every time.**

**Tests that cannot fail are worse than no tests.** Three separate instances:
the e2e test that always skipped, a `labelsFrom` test that passed with the
implementation gutted, and a single-flight test that passed with single-flight
disabled (the in-memory store never yields, so `tokio::join!` serialises). Now:
after writing a test, break the implementation and confirm it fails.

**Comments claiming a property are not the property.** A commit message asserted
"the line's text is never logged" while the code logged every word. If a commit
claims a guarantee, the guarantee needs a test.

**Four bugs reached the founder**, all in the same seam: SQL and network
behaviour invisible to the in-memory suite. `--features postgres` plus
`tests/postgres.rs` is how you see that seam. Use them.
