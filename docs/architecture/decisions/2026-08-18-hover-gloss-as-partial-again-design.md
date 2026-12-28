# Hover-gloss as a partial "Again"

> **Design decision at the time.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../../README.md#which-docs-to-use)

**Status:** approved 2026-08-18 (both builders). Supersedes the `hover_glossed`
treatment described in [docs/learning/review-algorithm.md](../../learning/review-algorithm.md)
§ "Modification 1".

## Problem

Revealing a gloss on demand is the clearest evidence savi ever gets that a word
was *not* known — nobody hovers a word they can read. The scheduler currently
reads it as the opposite.

`EncounterContext::HoverGlossed` applies `hover_glossed = 0.20` **stability
growth** plus `hover_difficulty_step = 0.25` (a quarter of the Again D-step).
The difficulty nudge points the right way; the stability term dominates and
points the wrong way. On a card at `S = 10 d`, `D = 5`, `R = 0.9`, hovering the
word today moves it to **15.0 days** — the act of admitting you didn't know a
word pushes its next review five days further out.

A second problem blocks the naive fix: the reveal fires the instant the label
renders, so a cursor crossing a subtitle on its way elsewhere produces the same
event as a deliberate lookup. Flipping the sign without a guard would punish
accidental mouse movement.

## Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | A qualifying hover applies a **scaled lapse**, not a full Again | Some hovers are confirmation ("I think it's X") rather than failure. λ interpolates, and is fittable once there is data. |
| 2 | It stays an **encounter**, never a synthetic `ReviewEvent` | A review observation is the trainer's ground truth; deriving one from the very signal being weighted would make the fit circular. `reviews` is not incremented. |
| 3 | Dwell is **measured at Level 1 and judged at Level 2** | `review.rs` already argues that collapsing a measurement at Level 1 destroys information the log cannot recover. Carrying `dwellMs` keeps the 1 s threshold retunable by a cloud deploy. |
| 4 | Rows with **no dwell keep today's behaviour** | Events are immutable (constraint #3). All existing `hover_glossed` history — which mixes deliberate lookups with accidental flicks — must not be retroactively re-read as failures. |
| 5 | **No repeat guard**: hovers compound | Founder's call. Hovering a word repeatedly *is* evidence of not knowing it. Accepted cost: rewinding one line three times while hovering counts as three failures. |
| 6 | **Both** hover surfaces count; **mining retracts** | One gesture, one meaning. But opening the study panel or clicking `+ Add to Anki` marks the hover as collection, not failure, and the reveal is withdrawn. |

## Level 1 — capture

The reveal is still reported the moment the label renders; the encounter
reporter owns the clock, so nothing is lost to a teardown.

- `noteHoverReveal(line, word, gloss)` — unchanged trigger. It fires when the
  real gloss replaces the `…` placeholder, so **translation wait time is
  excluded by construction**.
- `noteHoverRevealEnd(line, word)` — new. Fires when the label hides.
- `noteHoverRetract(line, word)` — new. Marks the reveal as mining.
- A reveal still open when the line finalizes is **closed at finalize**. The
  end-of-line hover-hold exists precisely so the user can keep reading past the
  cue; that dwell is the most important dwell there is.

**Dwell is the longest single continuous reveal, not the sum.** Three 400 ms
flicks at one word are three flicks, not a 1.2 s study.

Wire shape: `hoverGlossedWords` entries gain an optional `dwellMs`. Bare-string
and `{word, gloss}` entries keep working unchanged.

A **retracted** reveal is reported with `dwellMs` omitted, which lands it in the
"no dwell claimed" case and therefore on today's mild treatment. Nothing is
permanently lost: the mine is recorded independently as `ActionKind::Mined`.

## Level 2 — the scaled lapse

One new `DepthWeights` parameter, `hover_lapse` (λ), **anchored 0.6**, scaling
both axes toward a real Again:

```
S' = S + λ · (lapse_stability(S, D, R) − S)   // the formula an explicit rating-1 uses
D' = D + λ · 2·w6                              // λ of the full Again difficulty step
anchor = now                                   // the meaning was shown
reviews unchanged                              // not a graded review
```

λ is deliberately **one** number rather than a stability weight plus a
difficulty weight: λ *is* "how much of an Again this is". It also means
`data/depth_weights.json` needs no edit — the field is absent there, so it falls
back to `ANCHORED`, and that file's fitted-provenance block stays truthful.

Routing:

| Row | Treatment |
|---|---|
| `hover_glossed`, `dwell_ms ≥ 1000` | scaled lapse (new) |
| `hover_glossed`, `dwell_ms < 1000` | `hover_glossed` 0.20 growth + 0.25 D-step (today) |
| `hover_glossed`, `dwell_ms` NULL | as above (today) — history, old clients, retracted mines |

`HOVER_LAPSE_MIN_DWELL_MS = 1_000`, a `pub const` in `review.rs`: retunable by a
cloud deploy, no client release.

Effect on `S = 10 d`, `D = 5`, `R = 0.9`:

| | S | D |
|---|---|---|
| today | 10 → **15.0 d** | 5 → 5.45 |
| λ = 0.6 | 10 → **5.5 d** | 5 → 6.08 |
| full Again | 10 → 2.6 d | 5 → 6.71 |

All other `touch` bookkeeping — exposure counts, sense labels, `encountered_as`
rotation, both-directions reinforcement — is unchanged. Only the memory-state
update forks.

## Schema and API

Every column is nullable, with no backfill and no rewrite of history.

| Surface | Change |
|---|---|
| `savi-core` | `TokenEncounter.hover_dwell_ms: Option<i64>` (`#[serde(default)]`, wire `hoverDwellMs`) |
| daemon SQLite | `user_version = 9`: `ALTER TABLE token_encounters ADD COLUMN hover_dwell_ms INTEGER` |
| cloud Postgres | `0019_hover_dwell.sql`: `ADD COLUMN IF NOT EXISTS hover_dwell_ms BIGINT` |
| `POST /v2/events/watched` | `hoverGlossedWords` object entries gain optional `dwellMs` |
| `POST /v2/events` | no shape change; carries the DTO through |
| `packages/shared` | `TokenEncounter.hoverDwellMs?: number` |

Docs updated in the same commit: `database/token_encounters.md`,
`daemon-api/post-events-watched.md`, `review-algorithm.md`.

## Consequence worth stating

A hover-lapse lowers retrievability, and retrievability is exactly what
`POST /v2/gloss` thresholds on. So hovering a word once makes it **auto-glossed
inline** the next time it appears. This is a desirable loop and a visible
behaviour change within a single episode.

## Testing

- **savi-core**: a qualifying hover lowers stability and raises difficulty;
  sub-threshold and NULL-dwell hovers reproduce today's numbers *exactly*
  (regression lock on existing history); λ = 0 is a no-op; λ = 1 equals a
  rating-1 lapse; a first-ever encounter that is a qualifying hover behaves
  sanely from the passive seed; `DepthWeights` array round-trip at the new
  length.
- **daemon**: `dwellMs` round-trips watched route → SQLite → outbox → wire;
  upgrade from a `user_version = 8` database.
- **cloud**: the column round-trips through ingest and the Level-2 read.
- **extension**: dwell excludes translation wait; longest-continuous, not sum; a
  reveal open at line finalize is closed and counted; mine and study-panel
  retract.
