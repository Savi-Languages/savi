# SV-23 — Training the review depth weights from our own data

> **Design decision at the time.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../../README.md#which-docs-to-use)

> Design agreed with the founder 2026-07-31. Branch `sv-23`, off `sv-28` (the
> double-count fix is a hard prerequisite — see §8).
> Implementation: `crates/savi-cloud/src/train/`, `crates/savi-cloud/src/bin/train_weights.rs`.

## The problem

`DepthWeights` (`crates/savi-core/src/review.rs`) credits passive encounters
with hand-set fractions of a Good review's stability gain. The numbers are
anchored to the retrieval-practice literature but were never fitted to
observed behaviour. Every explicit reviewer rating is a ground-truth
observation — the model predicted retrievability `R`, and the user either
recalled or didn't — so the weights are a well-posed estimation problem.

## What kind of model this is

`Deck::fold` is a **mechanistic (structural) model**, not a feature-vector
model. There is no design matrix `X`: the map from history to prediction is a
simulator that walks events in time order and mutates stability/difficulty/
anchor by the FSRS-4.5 equations. θ (the depth weights) are knobs *inside* the
simulator, and each is a claim about the world ("an unaided sighting is worth
20% of a Good review's stability gain").

The consequence that matters: **model structure substitutes for data.** The
shape of forgetting is given by theory rather than learned, so the data is
spent on ~10 numbers instead of on discovering a curve. That is why this is
tractable at personal-tool scale while refitting the 17-weight FSRS vector is
not. The price is a non-convex objective with no analytic gradient, and the
standing risk that a wrong structural assumption gets absorbed into θ.

## §1 Parameter set (10)

The `bare` weight is split three ways by encounter **source prefix**, and
`ReviewAudio` gets its own knob rather than borrowing `bare`.

| # | Parameter | Anchored | Routed from | Support in the log |
| --- | --- | --- | --- | --- |
| 1 | `bare_read` | 0.20 | `Bare` + `source` `watch:` | 6,032 |
| 2 | `bare_heard` | 0.20 | `Bare` + `ambient:` | 7,485 |
| 3 | `bare_relisten` | 0.20 | `Bare` + `episode:` | 348 |
| 4 | `review_audio` | 0.20 | `ReviewAudio` | 485 |
| 5 | `glossed` | 0.10 | `Glossed` | 19,857 |
| 6 | `hover_glossed` | 0.20 | `HoverGlossed` | 91 |
| 7 | `line_incidental` | 0.04 | `LineIncidental` | 192 |
| 8 | `cross_from_comprehension` | 0.50 | comprehension rating → production card | 44 observable |
| 9 | `cross_from_production` | 1.00 | production rating → comprehension card | 44 |
| 10 | `hover_difficulty_step` | 0.25 | `HoverGlossed`, difficulty channel | 91 |

1–4 keep the `× R` scaling and partial anchor reset that `bare` has today.
5–7 keep their current shapes. Fit bounds: `[0, 1]` for 1–7 and 10; `[0, 1.5]`
for 8–9 so #9 is not pinned against its own boundary at 1.00.

`DepthWeights::ANCHORED` holds exactly this column as a named constant — the
literature-anchored vector, which moves only by human decision. It is the
fallback for pinned parameters and the reference every existing test asserts
against.

### Why the split happens at Level 2, not Level 1

Splitting `bare` by source means `Deck::fold` now parses the `source` string,
which contradicts `EncounterRef`'s standing comment that source is opaque to
the scheduler. Accepted deliberately: the alternative is new Level-1
`EncounterContext` variants, but every historical row is already written as
`bare` and events are immutable, so new variants would reclassify **nothing**.
Routing at Level 2 reclassifies all 13,865 existing bare encounters for free —
the recompute-don't-store property paying off, and the same move as the
`plausible_instant` filter.

## §2 From event log to training examples

```
Postgres ──► snapshot at a fixed events_seq ──► local cache file
                        │
                        ▼
           lemmatize once (θ-independent)  ──►  sorted timeline
                        │
                        ▼
        replay with θ ──► at each review, BEFORE applying it:
                          record (R̂, recalled, card, prior_reviews)
```

**No leakage.** At each `ReviewEvent` the harness reads the card's current
state, computes `retrievability(state, occurred_at_ms)` → R̂, and only then
applies the rating.

**One replay, shared with production.** `Deck::fold` delegates to
`Deck::fold_with_observations`; the trainer calls the same function production
does. Two code paths would mean fitting one model and shipping another.

**Snapshot bound.** Capture is live (ambient encounters grew by 355 between two
profiling queries). Every run pins `seq <= snapshot_seq` so it is reproducible
and re-runnable.

### Exclusions (each reported with a count)

| Rule | Why |
| --- | --- |
| Card had no prior state | `seed_for` returns a state anchored at *now* → R̂ = 1.0 exactly. Not a prediction, a structural artifact; a lapse against it produces a near-infinite loss that would dominate the objective. |
| Same-session relearning repeat | Mod 4 re-queues a lapsed card in the same sitting; minutes later R̂ ≈ 0.9996 and the rating is not independent — it is the same retrieval attempt retried after seeing the answer. Log-loss assumes independent trials. Keep the first rating per card per session. |
| Implausible timestamp | Already handled by `plausible_instant`. |

### The loss

Mean binary cross-entropy, R̂ clamped to `[1e-6, 1−1e-6]`:

```
L(θ) = −(1/n) Σ [ yᵢ·ln R̂ᵢ + (1−yᵢ)·ln(1−R̂ᵢ) ]
```

`y = 1` iff `rating >= 2`. Grades 2–4 are all successful recalls in FSRS's own
semantics; the grade only modulates the stability update afterwards. Collapsing
to one bit is also what the data supports — 92% of ratings are 1 or 4, leaving
87 rows in the middle. Classes are near-balanced (46.4% / 53.6%), so no
reweighting.

## §3 Baselines, measured before any fitting

| Baseline | Definition |
| --- | --- |
| **Base rate** | Always predict the observed pass rate. Log-loss = the entropy of that rate — 0.691 nats at 46.4%. |
| **Anchored** | Today's hand-set weights. |
| **Fitted** | Whatever the optimizer finds. |

**Stop condition (agreed).** If the anchored model does not beat the base-rate
baseline, SV-23 **reports that and stops** rather than fitting. A model with
full access to the event history that loses to a constant has a problem deeper
than its depth weights, and tuning them would paper over it.

A **calibration table** (reviews bucketed by R̂ in tenths, predicted vs observed
pass rate per bucket) accompanies every run. Log-loss says how wrong; the
calibration table says where.

## §4 Which knobs get freed — automatic pinning

The naive rule ("pin anything under N supporting encounters") needs another
hand-set threshold and only proxies what we care about. The real question is
whether letting a knob move explains outcomes better than chance.

Summed log-loss **is** the negative log-likelihood, which lets us use the
**likelihood-ratio test**. For nested models M₀ (parameter pinned) and M₁
(parameter free), under the null that the parameter does not matter, Wilks'
theorem gives `2·(LL₁ − LL₀) ~ χ²(1)`.

**Forward stepwise selection**, starting from all-pinned-at-`ANCHORED`:

```
free = {}
loop:
    for each pinned i: fit jointly over (free ∪ {i}), record LL
    take the best candidate
    if 2·(LL_best − LL_current) > threshold: free it; continue
    else: stop
```

Threshold: Bonferroni-corrected for 10 tests, `p = 0.05/10` → χ² ≈ 7.88 →
**3.94 nats**. The uncorrected bar (1.92 nats) is reported alongside. Every
pinned parameter reports the LL gain it *would* have bought, so near-misses are
visible.

This self-scales: a fixed bar in nats gets easier to clear as real effects
accumulate evidence, while noise does not.

**Two caveats, stated rather than buried.** (a) The parameters are bounded and
Wilks assumes an interior optimum; at a boundary the null is a 50:50 mixture of
χ²(0) and χ²(1) (Chernoff), so the plain critical value makes the test
*conservative* — it pins slightly more than strictly necessary. Erring toward a
literature-anchored default is the right direction to err. (b) Forward greedy
selection is not guaranteed optimal when parameters interact; at 10 parameters
the cost is acceptable and the procedure is explainable.

## §5 Optimizer

Non-convex surface, no analytic gradient. Finite-difference gradients are
rejected specifically because the anchor update truncates
(`((at_ms - anchor_ms) as f64 * r) as i64`), making the objective a step
function at fine scales — a small ε yields 0.0 or noise.

1. **Random search** — sample ~500 θ within bounds, keep the best 5. Cheap
   reconnaissance so the local method does not descend the first ditch it meets.
2. **Nelder–Mead** from each of the 5 survivors; take the best finish.
   Maintains a (d+1)-vertex simplex and moves by reflection / expansion /
   contraction / shrink. Derivative-free by construction.

Determinism: the RNG is seeded from a CLI flag so a run reproduces exactly.

## §6 Validation and the ship gate

**5-fold cross-validation grouped by card.** All reviews of one card stay in
one fold — a card's later reviews depend on its earlier ones, so splitting
mid-card leaks the answer. A time-based split is useless here: all 1,061
reviews landed in 2026-07.

**Adoption rule:** ship only if cross-validated log-loss beats the anchored
vector by more than one standard error of the difference. Otherwise the output
file keeps the anchored values and the report says why. The trainer
*recommends*; a human commits the JSON.

## §7 Code layout and output

| Where | What |
| --- | --- |
| `savi-core/src/review.rs` | 10-field `DepthWeights`, `ANCHORED`, source-prefix routing, `fold_with_observations` |
| `savi-core/data/depth_weights.json` | the active vector + provenance; parsed by `DepthWeights::default()` |
| `savi-cloud/src/train/` | loss, baselines, calibration, optimizer, LRT selection, grouped CV (pure — no Postgres) |
| `savi-cloud/src/train/extract.rs` | snapshot + cache, behind the `postgres` feature |
| `savi-cloud/src/bin/train_weights.rs` | the CLI |

Trigger surface is **CLI only** (option (a)): no admin endpoint, no new table.
Weights change through code review and deploy. An admin route and per-user
retraining stay future work — designing an API around a process nobody has
watched run would be premature.

The output file carries its own provenance so a weight vector is never a set of
anonymous magic numbers: fitted_at, snapshot_seq, observation and exclusion
counts, freed/pinned lists, and every log-loss figure including the CV pair.

## §8 Prerequisites and risks

- **SV-28 must be clean.** Duplicate encounters would drive `bare_*` and
  `glossed` toward zero — not because passive exposure is worthless, but to
  cancel out counting it three times. Confirmed clean by the founder
  2026-07-31; the residual <5 s repeat-pairs are legitimate re-plays and
  same-line words.
- **"Global weights" currently means one user's weights.** 1,061 reviews, all
  Leon, all Spanish (1,017 comprehension + 44 production). Khalifa has 0
  reviews. Stated in the output provenance so nobody later mistakes this for a
  population fit.
- **Only 2–3 parameters are likely to clear the LRT bar on this dataset.** That
  is the machinery working, not a failure.
- **Pre-registered prediction:** the fit should push `glossed` *down*. 19,857
  glosses at 0.10 is a lot of accumulated credit for passively being shown a
  translation. If the optimizer pushes it up, suspect the harness before
  believing the result.

## §10 Outcome of the first run (2026-07-31, appended after implementation)

The pre-registered prediction was **half right and mostly beside the point**.
`glossed` did want to go down — but it barely matters, and the parameter set as
designed could not fix the model.

**The stop condition fired.** Anchored 1.243 nats vs a base-rate constant's
0.652 on 615 usable examples. Per §3 the run halts and reports; a `--force`
flag was added to fit anyway *as a diagnostic*, and a halted run never adopts.

**Why, precisely.** The added `state_at_review` diagnostic shows stability at
review time is 0.49 days at p25, median **and** p75 — the seed value, unmoved.
Passive encounters cluster in time; each moves the anchor nearly to now, so the
next sees `r ≈ 1` and `stability_increase → 1`. FSRS's spacing effect working as
designed makes the depth weights close to **inert** on exactly the population
the reviewer asks about. The dominant term is the seed, which was hard-coded to
`initial_stability(1)` = 0.4872 days — the model asserting that hearing a word
once leaves it as strong as failing a review of it does.

**Scope note.** An eleventh parameter, `passive_seed_stability`, was therefore
added. This is defensible under the issue's own text, which scopes in "the
bare-encounter partial-anchor rule" alongside the weights, but it goes beyond
the ten agreed in §1 and is flagged for the founder rather than assumed.
`ANCHORED` holds 0.4872, so behaviour is byte-identical until a fit is adopted.

**Forced-fit result.** Freeing it (χ² 260.8) plus `review_audio` (χ² 174.8)
moves cross-validated log-loss 1.243 → 0.913 at 9.2 SE, and calibrates 73% of
observations nearly exactly (predicted 0.368 / observed 0.387; predicted 0.418 /
observed 0.411). Still short of the 0.652 base rate, so the halt stands.

**Two findings that are not weight values.**

1. `ReviewAudio` encounters are timestamped at review time and sort *before* the
   rating, so the card's own audio playback reinforces the card immediately
   before the prediction for that same rating is read. `review_audio` is driven
   to its floor, which may be patching that artifact rather than measuring a
   memory effect. Needs a model decision, not a fit.
2. The seed lands on the **floor** of its range — the data wants lower still, so
   this is a direction, not a number, and the model shape is implicated rather
   than just the parameter value. Compounded by selection bias: the reviewer
   deliberately picks urgent words, so this describes the words the scheduler
   chose to ask about, not all passively-met words.

The residual miscalibration lives entirely in cards with real graded history,
where the pre-trained FSRS-17 vector drives the prediction — explicitly out of
SV-23's scope.

## §9 Testing

- **Synthetic recovery test (the critical one).** Generate an event log from a
  known θ\*, sample review outcomes from the model's own R, and check the
  fitter recovers θ\* within tolerance. If it cannot recover truth from data it
  generated itself, nothing it says about real data is worth reading.
- Leakage test: a review's own rating must not affect its recorded R̂.
- Exclusion tests: no-prior-state and same-session-repeat rows are dropped.
- Routing test: each source prefix reaches its intended weight.
- LRT test: a parameter with no supporting data stays pinned.
- `DepthWeights::default()` parses the shipped JSON and equals `ANCHORED`
  before any fit is adopted.
