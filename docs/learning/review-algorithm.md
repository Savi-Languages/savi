# The Savi review algorithm (SV-20): modified FSRS

> Implementation: `crates/savi-core/src/review.rs` and `crates/savi-core/src/wordvalue.rs`. Serving: `crates/savi-cloud/src/routes/review_session.rs` (`/v2/review/{lang}/session`) and `crates/savi-cloud/src/routes/words.rs` (`/v2/words/{lang}/proficiency`). Confirmed with the founder 2026-07-25/26; selection replaced 2026-08-24 (SV-45).

Savi's reviewer schedules flashcards with **FSRS-4.5** (Jarrett Ye 2022, Anki's current default scheduler), modified to fit savi's defining property: the event log is dominated by **irregular passive encounters** (watching with/without glosses), not scheduled reviews. Everything below is a **pure recomputable fold** over the append-only event streams — no schedule state is ever stored (hard constraint #3; `docs/database/README.md`).

## Why FSRS (over SM-2 and HLR)

- **SM-2** (Woźniak 1987): interval × ease-factor per grade. No memory model — irregular timing and passive exposure have no principled hook. Rejected.
- **HLR** (Duolingo 2016, Settles & Meeder): recall p = 2^(−Δt/h) with the half-life regressed from features. Encounter depth would fit beautifully *as a feature*, but the method's value is fitting weights on big data — at two users we'd hand-pick them anyway. Rejected.
- **FSRS**: per-card **Difficulty D** ∈ [1,10], **Stability S** (days for recall probability to decay to 90%), **Retrievability R(t)** derived from S and elapsed time. Best-benchmarked of the three; ships pre-trained weights that work with zero per-user data; R is evaluated at *actual* elapsed time, so unscheduled events are native. Its R/S/D decomposition also directly supplies the two numbers the rest of SV-20 needs: per-word **proficiency** (→ glossing) and the **urgency** math.

### FSRS-4.5 base (as implemented)

- Weights `FSRS_WEIGHTS: [f64; 17]` — the open-spaced-repetition pre-trained defaults (`review.rs`).
- Forgetting curve `R(t) = (1 + (19/81)·t/S)^(−0.5)`, so R(S) = 0.9.
- First graded review: `S₀ = w[grade−1]`, `D₀ = w4 − (grade−3)·w5` (clamped [1,10]).
- Later success: `S′ = S · SInc`, `SInc = 1 + e^{w8}·(11−D)·S^{−w9}·(e^{w10·(1−R)}−1)·hard·easy` (hard = w15 for grade 2, easy = w16 for grade 4). Note `SInc → 1` as `R → 1`: **the spacing effect is built in** — re-encountering a just-seen word gains ~nothing, so binge exposure self-attenuates.
- Lapse (grade 1): `S′ = w11·D^{−w12}·((S+1)^{w13}−1)·e^{w14·(1−R)}`, capped at S.
- Difficulty: `D′ = w7·D₀(4) + (1−w7)·(D − w6·(grade−3))` (mean-reverting).
- Grades: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy (reviewer hotkeys 1–4).

## The card model: (lemma, sense, direction)

A **card** is a `(lemma, sense_key, direction)` pair, each with its own full FSRS state:

- **sense_key** = the normalized shown gloss label (`normalize_sense_key`: lowercase, trim, strip one leading "to/a/an/the"), so "llevar → carry" and "llevar → wear" schedule independently — the user's differing per-sense familiarity is preserved, never averaged away. Words with only bare history hold a placeholder sense (`""`); its state **seeds** the first real sense (word-form familiarity transfers) and it triggers fallback gloss generation at session time.
- **direction** ∈ comprehension (target→known) | production (known→target), scheduled independently (standard two-direction-card practice) so strong recognition doesn't suppress production practice.
- Presentation caps senses at **3** per word (top-3 by encounter count) — the issue's double/triple side-by-side card row; each sense is rated separately.

## Modification 1 — confidence-weighted implicit reviews

Passive encounters apply a **fractional Good-review** stability update:

```
S′ = S · (1 + w · (SInc(S, D, R) − 1))
```

with one config vector of weights (`DepthWeights`, `review.rs`):

| Event | Parameter | w | Anchor reset | Difficulty |
| --- | --- | --- | --- | --- |
| bare, read on screen (`watch:`) | `bare_read` | **0.20 · R** | **partial** — anchor moves toward now by fraction R | unchanged |
| bare, heard in ambient audio (`ambient:`) | `bare_heard` | **0.20 · R** | partial | unchanged |
| bare, heard in the re-listen player (`episode:`) | `bare_relisten` | **0.20 · R** | partial | unchanged |
| the card's own word played aloud in a review | `review_audio` | **0.20 · R** | partial | unchanged |
| inline-gloss encounter | `glossed` | 0.10 | full | unchanged |
| hover-gloss encounter, **held ≥ 1 s** | `hover_lapse` (λ) | **0.6 — a partial lapse, not growth** | full | +λ of the "Again" step |
| hover-gloss encounter, brief or unmeasured | `hover_glossed` | 0.20 | full | +25% of the "Again" step (`hover_difficulty_step`) |
| a word co-occurring in a played example line | `line_incidental` | 0.04 · R | partial | unchanged |
| a scene line shown as text (`chat:read:`) | `chat_read` | **0.25 · R** | partial | unchanged |
| the same scene line spoken aloud (`chat:heard:`) | `chat_heard` | **0.25 · R** | partial | unchanged |
| the learner produced a word in a scene, unaided (`chat:spoken:`) | `chat_spoken` | **0.40 · R** | partial | unchanged |
| the learner produced a word that was on screen (`chat:echo:`) | `chat_echo` | **0.10 · R** | partial | unchanged |
| comprehension review → production pair | `cross_from_comprehension` | 0.50 | full | unchanged |
| production review → comprehension pair | `cross_from_production` | 1.00 | full | unchanged |

Plus one parameter that is not a fraction: **`passive_seed_stability`** (0.4872
days) — the stability a card is seeded with the first time it is met passively,
before any grade exists. It was hard-coded until SV-23 found it to be the term
that actually dominates predictions about passively-met words; see *Fitting the
depth weights* below.

The three-way `bare` split routes on the encounter's **source prefix** at Level
2, so the whole historical log reclassifies without touching an immutable row.

Explicit ratings apply the full FSRS update. Sense attribution: labeled encounters reinforce **their** pair; bare encounters reinforce all pairs of the lemma. Receptive encounters reinforce both directions (documented simplification).

### Why a held hover is a partial "Again" (2026-08-18)

Revealing a gloss on demand is the clearest evidence this log ever carries that
a word was **not** known — nobody hovers a word they can read. The scheduler
read it as the opposite for the better part of a year.

`hover_glossed` applied 0.20 *stability growth* plus a quarter of the Again
difficulty step. The difficulty nudge pointed the right way; the stability term
dominates and pointed the wrong way. On a card at `S = 10 d`, `D = 5`,
`R = 0.9`:

| | S | D |
| --- | --- | --- |
| old treatment | 10 → **15.0 d** | 5 → 5.45 |
| `hover_lapse` λ = 0.6 | 10 → **5.5 d** | 5 → 6.08 |
| a real "Again" | 10 → 2.6 d | 5 → 6.71 |

Admitting you did not know a word made savi ask you about it *five days later*
than if you had said nothing.

The update is the graded path's own arithmetic, scaled:

```
S' = S + λ · (lapse_stability(S, D, R) − S)
D' = D + λ · 2·w6
anchor = now
```

so λ = 1 is exactly a rating-1 lapse and λ = 0 is exactly no change. λ is **one**
number governing both axes on purpose: it *is* "how much of an Again this is".
It is not 1.0 because a hover is not quite a failed graded review — some hovers
are confirmation ("I think it's *X*") rather than blank incomprehension, and
unlike a rating there was no prompt.

`reviews` is deliberately not incremented and no `ReviewEvent` is synthesised. A
[`ReviewObservation`](#fitting-the-depth-weights) is the trainer's ground truth;
deriving one from the very signal the depth weights weight would make the fit
circular.

**What makes flipping the sign safe is the dwell gate.** The reveal fires the
instant the label renders, so a cursor crossing a subtitle on its way elsewhere
used to produce the same event as a deliberate lookup. Clients now report
`hoverDwellMs` — the longest single continuous reveal, measured from when the
real label replaced the placeholder, so translation latency is excluded — and
only a reveal past `HOVER_LAPSE_MIN_DWELL_MS` (1000 ms) earns the lapse. The
threshold lives here, at Level 2, so retuning it is a cloud deploy rather than a
browser-extension release.

A row with **no** dwell keeps the old treatment, and that covers three cases
deliberately: all pre-2026-08 history (immutable, and full of accidental
crossings), clients too old to measure it, and reveals the user **mined** from —
where the gesture was collection, not failure. So this correction re-reads
exactly zero existing events.

Two consequences worth stating:

- **Hovers compound, by decision.** There is no once-per-day guard: hovering the
  same word on three lines applies three lapses (10 → 5.5 → 3.1 → 1.9 d).
  Hovering a word repeatedly *is* evidence of not knowing it. The accepted cost
  is that rewinding one line three times while hovering counts as three
  failures.
- **A hover now makes a word auto-gloss.** The lapse lowers retrievability, and
  retrievability is exactly what `POST /v2/gloss` thresholds on — so looking a
  word up once gets it labelled inline next time it appears.

### Why bare is scaled by R, and why it can exceed glossed

This section was previously titled "depth-weighted" and gave bare a flat `0.05`
— below glossed. That was **backwards on its own terms**, as the founder
pointed out: a bare word demands the retrieval that a glossed one hands you.
Retrieval beating restudy is the finding this product's first stage rests on,
so ranking unaided exposure *below* being told contradicted the model's own
justification.

What the flat `0.05` actually encoded was not depth but **confidence that
anything happened at all**: a gloss on screen is proof the meaning was
presented, whereas a bare word may have been read, skimmed, or misparsed. Two
different axes, conflated under one name.

Scaling separates them. `R` is the model's own estimate that the retrieval
succeeded, so `w = 0.20 · R` pays retrieval-grade credit exactly in proportion
to how likely the retrieval was. This also stops the model contradicting
itself: the **anchor** already moved by exactly this fraction, so stability now
follows the rule the clock always did.

The consequences are worth stating, because they are not intuitive:

- **Bare beats glossed when you probably knew the word** — 2.0× at R ≈ 1,
  1.8× at R = 0.9, 1.3× at R = 0.65.
- **Glossed beats bare once you probably didn't** — the crossover sits near
  R ≈ 0.45, below which being shown the meaning is real restudy while an
  unobserved retrieval most likely never occurred.
- **The credit curve is humped, not monotonic.** `SInc` shrinks toward 1 as
  R → 1, so a word you certainly knew has little left to strengthen; and the
  `· R` factor vanishes as R → 0. Peak credit lands around R ≈ 0.44 — the word
  that was genuinely effortful to recall but probably still recalled.
- **Spaced unaided repetition now matures a word faster than aided**: ~8 weekly
  bare encounters against ~14 glossed (`passive_exposure_reaches_maturity_slowly`).

Glossing is also endogenous, which sharpens the case: labels only appear below
the user's proficiency threshold, so a bare word is usually one the scheduler
already believes is known — and reading it at native speed without reaching for
help is the most authentic evidence the system ever observes.

**Open question for the research report.** `0.20` as the ceiling is hand-set,
like every other weight here, and the crossover point falls out of it rather
than being chosen. Fitting these against real review outcomes remains future
work (see below).

## Modification 2 — reviews are encounters

Every rating also lands in `token_encounters` with `encounter_context` `review_comprehension` / `review_production` (deepest contexts), so exposure counting and future projections see reviewer activity. The FSRS fold **ignores** those encounters — the paired `ReviewEvent` carries the update — preventing double-counting.

## Modification 3 — selection by expected comprehension (SV-45)

With a capped session, "due" matters less than "what is worth the slot". The
score is the derivative of **expected comprehension** — the chance a random
token of the learner's material is understood:

```
C(t)     = Σ_w  p_w · R_w(t)
score_w  = p_w · ( E[R_w(H) | reviewed now] − E[R_w(H) | not reviewed] )
```

with `H` = `REVIEW_HORIZON_DAYS` (90). The value term and the retention term
**multiply** because comprehension is a probability-weighted sum: the chance you
meet the word, times the chance you know it when you do. Adding them would
review a word you already know perfectly for being frequent, and a worthless
word for having a large gain; multiplication zeroes correctly on both sides.

- Word score = max over its presentable senses. Selection takes the top-N;
  candidates within ±5% of the cutoff are seed-shuffled (per user+day) so
  near-ties rotate instead of starving.
- **A due gate sits in front of the ranked half** (`SessionScoring::require_due`,
  Anki's rule): a word whose every presentable sense is still at or above
  [`DESIRED_RETENTION`] is not at risk, and does not enter. See below.
- **`p_w` is a Bayesian posterior** (`wordvalue::WordValue`): a Dirichlet prior
  from the static frequency list, updated by the learner's own **distinct
  exposure days**. `p̂_w = (m·q_w + c_w)/(m + n)`, `m` = 10,000 pseudo-tokens.
  Counting days rather than occurrences is the standard document-frequency
  correction — one episode saying a character's name forty times is one day of
  evidence. A language with no list passes a flat `q` and the formula degenerates
  to a Lidstone-smoothed empirical rate; Japanese uses its lemma-ranked list.
- **Both branches carry the passive exposure the word gets anyway.** This is the
  term a conventional SRS has no need for: here, listening moves memory, so
  skipping a review is not "no reinforcement". The branches differ only in
  whether a review happens now.
- **Occurrences are a distribution, not a mean** (`wordvalue::EncounterModel`):
  negative binomial, fitted on the real log. Using the mean would be a Jensen
  error — see *The encounter model* below.

`urgency()` — the SV-20 score, `benefit(now) − benefit(T_alt)` — is **retained
unchanged** and still reported on every card and word row for wire
compatibility. It no longer decides anything.

### Why the urgency score had to be replaced

Measured on the production log (4,843 ratings, 2,425 cards, 32 days), counting
only reviews on a **later day** — same-session relearning is Modification 4, not
re-selection:

| first grade | n | reviewed on 2+ days | 3+ days |
| --- | --- | --- | --- |
| FAIL (Again) | 979 | 270 (28%) | 35 (4%) |
| PASS | 767 | **44 (6%)** | 11 (1%) |

94% of words the learner got **right** were never reviewed again. The cause is
structural, not a tuning error. `urgency` is measured in *days of stability*, so
its magnitude scales with the card's stability; and `benefit` **increases** with
wait time across the whole practical range, because that is FSRS's spacing
effect. So every graded card scores negative, and the ranking degenerates into
"whose urgency is least negative" — which is simply "whose stability is
smallest". Passively-heard, never-graded cards sit at ~0 and win at every
`T_alt`, and watching refills that pool indefinitely:

| card (all exactly due, R = 0.9) | S | urgency @ T_alt=30d | @70d |
| --- | --- | --- | --- |
| heard once, never reviewed | 0.02 d | **+0.09** | **+0.13** |
| reviewed 1× | 3.7 d | −20.96 | −23.49 |
| reviewed 3× | 47.6 d | −36.53 | −73.70 |

Being thirty days overdue does not rescue a graded card. Note also that the
SV-23 seed fit (0.4872 → 0.02) *mitigated* this: with `ANCHORED` weights 96% of
words are reviewed exactly once.

`tests/sv45_acceptance.rs` measures the same quantity through the real
`assemble_session`. It scores the old rule at **5%**, against production's 6% —
which is what makes the **88%** the new score reaches credible.

Coming back is not the whole claim, though: the schedule also has to track the
forgetting curve. Measured in the same run, by review index:

| review # | n | median R when shown | median gap |
| --- | --- | --- | --- |
| 1 | 472 | 0.358 | — |
| 2 | 425 | 0.822 | 3.0 d |
| 3 | 313 | 0.883 | 4.0 d |
| 4 | 224 | 0.898 | 6.0 d |
| 5 | 138 | 0.893 | 5.0 d |

Repeat reviews land on the [`DESIRED_RETENTION`] line, and the interval expands.
Two things the table says that are worth stating plainly:

- **First reviews cannot land near the line**, and that is the seed's doing, not
  selection's. At `passive_seed_stability` = 0.02 d a passively-heard word's
  retrievability collapses within hours, so every first review is late by
  construction. Raising the seed (Future work) would pull this up.
- **Intervals expand more slowly than pure FSRS spacing would** — 3 → 4 → 6 days
  against a textbook 3 → 9 → 27. That is the objective working as specified
  rather than a defect: a marginal review of a high-`p_w` word is worth more
  than one of a rare word, so slots go to keeping valuable words sharp instead
  of pushing every card to its longest interval. The cost is slightly more
  reviews per word, spent on the words carrying comprehension.

### Why a due gate as well as the score

The objective already scores a not-yet-due card low — there is little
retrievability left to gain. What it does not do is score it **zero**: gain is
multiplied by the word's value, so a very frequent word with a tiny gain can
still outrank a rare word with a large one. Measured over a 90-day simulation,
that put **27% of every session** into cards at R ≥ 0.9 — and 432 of those 486
slots came from the ranked half, not from the exploration slice. Time the
learner correctly experiences as waste.

A hard gate rather than a scoring tweak, because "not due" is a constraint and
not a preference: reviewing early also *harms* the schedule, since FSRS grants
less stability the higher retrievability was when the card was shown. With it:

| | without gate | with gate |
| --- | --- | --- |
| slots on cards at R ≥ 0.9 | 27.0% | **3.0%** |
| …from the ranked half | 432 | **0** |
| …from the exploration slice | 54 | 54 |

**The exploration slice is deliberately exempt.** SV-23 draws it uniformly
*including* words the model is confident about, precisely because those are the
beliefs ranked selection would never test; gating it would restore the closed
loop it exists to break. So a session still contains the occasional word you
know well — measured at 3% of slots, all of it exploration — and that is the
slice working, not the gate failing.

Two consequences worth stating:

- **`word_standings` and `urgency_histogram` must NOT gate**
  (`SessionScoring::including_not_due`). They describe every candidate rather
  than choosing between them: the word list needs a row for a word that is not
  due, and the not-yet-due mass is most of the backlog curve.
- **When nothing is due the session is SHORT**, not padded. Topping it back up
  to the requested size is the tempting fix and the wrong one — it would
  reintroduce exactly the early reviews the gate removes.
  `a_deck_with_nothing_due_yields_a_short_session_rather_than_filler` pins it.

The cost is real but small: PASS-return moves 88% → 76% (against 5% for the rule
being replaced), because a card whose stability has grown past the horizon no
longer returns inside it. Those cards are genuinely not at risk. Intervals also
expand further once early reviews stop (the 4th-review gap moves 6 → 8 days),
which is the spacing effect being allowed to work.

### Why the value term is not optional

A bare retention objective — the same horizon maths with every word worth 1 —
fixes the headline number and **regresses the thing that matters most**. Of
words FAILED on their first review, the share ever reviewed again:

| rule | hard words returning |
| --- | --- |
| urgency (the rule being replaced) | 83% |
| bare horizon, no value term | **77%** |
| with the value term | 94% |

Rescuing a difficult, low-stability card buys less retrievability per slot than
introducing an easy one, so an objective that counts words makes it *rational to
give up on anything hard*. That is the proxy-gaming failure in its clearest
form, and the value term is what prevents it. `sv45_acceptance` asserts against
it directly.

### The encounter model

How a word's rate becomes a count over the horizon, fitted on the real Spanish
log (4,789 words, 14-day window; `data/encounter_model.json`).

**Occurrences are over-dispersed, not Poisson.** Dispersion `r = 0.706`;
log-likelihood −9,158 against −13,410 for Poisson. Watching is bursty — words
arrive clumped by episode and topic — and the consequence is zero-inflation
exactly where it matters:

| predicted occurrences | words | ratio actual/predicted | **got NOTHING** |
| --- | --- | --- | --- |
| 0.5 – 2 | 2,306 | 0.57 | **81%** |
| 2 – 10 | 1,524 | 0.56 | 39% |
| 10 – 50 | 728 | 0.56 | 6% |
| 50+ | 231 | 0.68 | 0% |

The ratio is flat; the zero-inflation is not. For the mid-frequency band the
reviewer actually competes over, the mean says "this will be maintained" and
81% of the time nothing arrives. Hence the expectation over `K` rather than
`R` at the mean.

**Dispersion is not scaled by the horizon.** Aggregating independent windows
would add the size parameter (`r_H = r₁₄·(H/14)`), but watching is correlated
week to week — one show for a fortnight — so that scaling understates the zeros
at long horizons in a known direction. Measured end-to-end it collapses the fix
entirely (PASS-return 5%, i.e. no better than the rule being replaced) while
holding `r` fixed gives 64%. Thirty-two days of log cannot distinguish the two
bounds; constant `r` is the conservative one, and the loss is asymmetric —
under-trusting passive maintenance costs redundant reviews, over-trusting costs
forgotten words. Revisit once the log passes 90 days.

Refit with:

```sh
set -a && . crates/savi-cloud/.env && set +a
cargo run --release -p savi-cloud --features postgres --bin train-encounter-model -- --lang es
```

Read-only, and it writes nothing: it prints the report and the JSON body, and a
human commits `data/encounter_model.json`. Deliberately no `--write` — the
horizon it can be fitted at is shorter than the horizon the objective consumes,
so adopting a fit is a judgement call. The maths lives in
`savi-cloud/src/train/encounters.rs` and is unit-tested on synthetic data it
generated itself (parameter recovery, Poisson-vs-NB discrimination, and that
the forecast never peeks at future volume).

**`passive_efficacy` = 0.25, and it is a different quantity from the count.**
The count forecast is roughly accurate (≈0.6 aggregate on the log). The *effect*
is not: SV-23 measured observed recall **flat** across encounter counts (0–2:
0.422, 3–4: 0.403, 5–7: 0.423 — see below), so the depth weights over-credit
what a passive encounter does. Collapsing the two into one "trust" scalar was an
earlier error in this work. Holding all else fixed, efficacy 1.00 → 0.25 moves
PASS-return 33% → 64%. It is **bounded rather than guessed**. Re-running SV-23's depth-weight fitter on
the current log (2026-08-24; 4,945 ratings, 2,885 usable — 4.7× the data behind
the 0.02 seed) now *identifies* every passive-reinforcement weight and drives
them to essentially nothing: `bareRead` 0.200 → 0.000 (χ² 26.1), `bareHeard` →
0.000 (61.2), `glossed` 0.100 → 0.007 (51.3), against a bar of 7.88. That is an
independent estimate of the same physics from different ground truth — review
outcomes rather than the encounter stream — so the honest range is **[0, 0.25]**
and 0.25 is its conservative end. Every value inside it makes the fix stronger,
so the error is in the safe direction.

It is deliberately not moved to the fitted value. Even fitted, that model still
loses to a constant predictor (0.758 nats against 0.689); it is one user; and
`bare_read = 0` would be a product claim rather than a tuning change — watching
would never advance a word toward Known, and proficiency, hence glossing, would
collapse to reviews-plus-seed. Revisit when the memory model can beat a base
rate.

### Occurrence placement within the horizon (SV-48)

`GainScorer::table` needs, for each `k = 0..=K_MAX`, the retrievability at the
horizon if exactly `k` passive occurrences land between now and then — it does
not need to know *when* within the horizon they land, except that placement
changes the answer (an occurrence early in the horizon has decayed further by
the time `R(H)` is measured than one late in the horizon).

Shipped in **0.53.0**: occurrences land on a **fixed cadence**,
`H·i/(K_MAX+1)` for `i = 1..=k` — entry `k` reuses entry `k−1` plus one more
effect, so the whole table costs `O(K_MAX)` updates.

Replaced the previous **Poisson order-statistic placement**: `k` occurrences
at `H·j/(k+1)`, `j = 1..=k` — the mean order statistics of `k` uniforms, which
is the *correct* placement for a Poisson process conditioned on exactly `k`
arrivals. It was also `O(k)` per table entry, hence `O(K²)` per table, which is
what made a show simulation cost 4.3e9 FSRS updates and blew through Firebase's
60s proxy cap (see `docs/learning/show-simulation.md`'s SV-48 section). The fixed
cadence is the `O(K)` replacement.

The two schemes agree at `k = K_MAX` (both fill the horizon) and diverge most
at small `k`, where an occurrence now arrives early in the horizon rather than
in the middle of it — so gains, and therefore session selection, shift versus
pre-0.53.0 runs. That was a signed-off modelling decision, not an
optimization slipped in unannounced. See the comment on `GainScorer::table` in
`crates/savi-core/src/review.rs` for the full derivation.

## Modification 4 — relearning within the session

Rating a sense **Again** re-queues it to reappear later in the same session,
behind `RELEARN_GAP` (5) other presentations, and it stays in the session until
it earns a passing grade. This is Anki's relearning-steps behaviour, with card
COUNT standing in for Anki's 10-minute delay — a session is short enough that
counting cards is the honest analogue of waiting.

**Why.** A failed retrieval plus feedback is not retrieval practice. The
finding this product's first stage rests on (Roediger & Karpicke) is that
re-*testing* after a failure is what produces durable retention, and that
dropping an item the moment it has been seen costs long-term recall. Ending a
sitting on a word you never once produced leaves exactly the gap you sat down
to close.

**Only the failed sense comes back.** Re-asking the senses you got right would
be busywork, and worse, would re-grade them — feeding the scheduler attempts
the user never made. Two failed senses of one word bring the word back **once**,
asking about both.

**The repeat is recorded.** It is a real graded retrieval attempt, and hard
constraint #3 makes the log the honest record of what happened. It is also
nearly free to the scheduler: FSRS-4.5's `stability_increase` carries an
`exp(w10·(1 − r)) − 1` factor, and minutes after a review `r ≈ 0.9996`, so that
factor is ≈ 0 and `SInc ≈ 1`. Measured: three extra same-session grades move
stability by about **0.35%** (`a_same_session_repeat_barely_moves_stability`).
Not exactly zero — `r` is not exactly 1, and the difficulty update feeds back —
but far too small for a relearning loop to inflate memory strength. FSRS-4.5
declines to credit same-day repeats by construction; no special case is needed.
(FSRS-5 models short-term steps explicitly via `w17`/`w18`; if we upgrade, this
is the paragraph to revisit.)

**Throughput counts distinct words per day, not grades.** Otherwise relearning
would inflate the measured pace — rewarding the user with a "faster" pace for
failing more — which shortens `t_alt` and quietly reshuffles urgency ranking.
`Deck::review_day_words` is a set of `(day, lemma)` for this reason.

**The session's denominator grows.** Progress reads `pos + 1 / queue.length`,
and the queue lengthens as things lapse; showing the original card count would
tick past its own total.

## Exclusions

Grammar words never enter (the analyzer's `is_reportable` drops function words; JA also drops `固有名詞` proper nouns). Spanish proper nouns are excluded at assembly by a case heuristic: >80% of a lemma's encounter surfaces uppercase-initial ⇒ skip (`is_probable_proper_noun`).

## The proficiency by-product (→ glossing)

Per-lemma **proficiency** = exposure-weighted mean retrievability of the comprehension pairs (weights = per-pair encounter counts + 1). Served by `GET /v2/words/{lang}/proficiency`; the extension glosses a word when proficiency < the roaming setting `review.glossThreshold` (**default 0.8** — deliberately under FSRS's 0.9 retention convention: under-glossing is cheap because hover is one gesture away *and* yields a better learning signal, while over-glossing silently destroys retrieval practice). Absent lemma ⇒ 0 ⇒ gloss. Buckets remain the fallback signal when the endpoint is unavailable.

## Determinism

`Deck::fold` + `assemble_session` are pure: callers pass `now_ms` and the shuffle seed. A card's score depends on that card and its word value alone — never on which other cards share the deck. That is not free: SV-45's first draft memoised the horizon table on a quantised card key, so a group of similar cards shared whichever table `HashMap` iteration order populated first, and sessions stopped being reproducible. `a_card_scores_the_same_alone_as_it_does_in_a_crowd` pins it. The cloud seeds with `user-hash ⊕ epoch-day`, so a session is stable within a day and rotates across days.

## Fitting the depth weights (SV-23)

The weights above are **hand-set**, and `crates/savi-cloud/src/train/` exists to
check them against evidence. Every explicit rating is a ground-truth
observation: the model predicted retrievability `R`, and the user either
recalled (`rating >= 2`) or did not. Minimizing the log-loss of `R` against
those outcomes is a well-posed few-parameter fit — unlike refitting the
17-weight FSRS vector, which stays at the pre-trained defaults.

```sh
set -a && . crates/savi-cloud/.env && set +a
cargo run --release -p savi-cloud --features postgres --bin train-weights -- --lang es
```

Read-only against Postgres, snapshot-bounded at a fixed `events_seq` so a run
reproduces. It prints a report and recommends; a human commits
`crates/savi-core/data/depth_weights.json`. There is no admin endpoint and no
new table — weights move through code review and deploy.

**Two vectors, deliberately.** `DepthWeights::ANCHORED` is the hand-set,
literature-reasoned column above; it moves only by human decision and is what
every scheduler test asserts against. `DepthWeights::default()` is the
**active** vector, parsed from `data/depth_weights.json`. They are currently
identical — no fit has been adopted.

### The `bare` split

`bare` became three weights, routed on the encounter's **source prefix** at
Level 2: `bare_read` (`watch:`), `bare_heard` (`ambient:`), `bare_relisten`
(`episode:`), plus `review_audio` for the card's own read-out. Routing at Level
2 rather than minting new `EncounterContext` variants reclassifies the entire
existing log for free — historical rows are all written as `bare` and events are
immutable, so new contexts would reclassify nothing. Same division of
responsibility as the `plausible_instant` filter.

### Scene practice (SV-10) — four more, one segment deeper

Situation practice adds four `bare` sources, and they follow the same
precedent for the same reason. One prefix could not carry them, because a
scene produces four different acts, so `bare_for_source` inspects a second
segment for `chat:` only: `chat:<modality>:<sceneId>`.

- **`chat_read` / `chat_heard` (0.25)** sit above `bare_read`'s 0.20. A
  subtitle can be skimmed while the video runs on; a line in a scene is one the
  learner has to answer, and that response obligation is the evidence they took
  it in. Shown and spoken are separate encounters — reading a sentence and
  hearing it are different retrievals, and for a listening-first product the
  difference is the product.
- **`chat_spoken` (0.40)** is unaided production: recall plus articulation with
  nothing on screen to copy from. The deepest signal the passive log carries,
  and still well below a graded 1.0, because nobody asked and nobody marked it
  right.
- **`chat_echo` (0.10)** prices the **echo hazard**. A scene deliberately feeds
  the learner its target words — the planner picks them, characters work them
  in, the steer pushes them forward — so repeating one that is visible on
  screen is copying, not retrieval. It is level with `glossed`, because in
  effect the answer was handed over. The encounter is never dropped: production
  counts whether or not it was correct and whether or not it was cued, and only
  the weight changes.

Which of the two a word gets is decided **client-side**, because the client is
the only party that knows what it rendered and when (a one-minute window). The
cloud sees a posted line; the model sees its own output.

All four scale by R like the other unaided contexts, which is the guard that
matters here: a word the model believes the learner does not know earns almost
nothing even if they echo it.

**None of them are fitted yet**, and cannot be — no log contains a scene. They
stay pinned at their anchored values until real data exists, which the
trainer's `selection_frees_the_parameters_the_generator_actually_used` test
asserts explicitly. A separate test feeds the generator synthetic scene
encounters and checks the four become identifiable, so the difference between
"no data yet" and "the routing was never wired up" is visible.

Generated scene lines are excluded from `encountered_as`: a flashcard's example
sentence is a quality-sensitive surface, and a model's improvisation is not the
same evidence as a line the learner met in the wild.

### How it decides what it may fit

A free parameter always lowers training loss, so "the loss went down" is not
evidence. Summed log-loss is a negative log-likelihood, so the harness uses the
standard **likelihood-ratio test** on nested models (pinned vs free):
`2·(LL₁ − LL₀) ~ χ²(1)`, Bonferroni-corrected across the eleven tests to a bar
of **7.88**. Forward stepwise selection frees one parameter at a time until
nothing clears the bar. Everything else keeps its ANCHORED value. Adoption
needs a further gate: 5-fold cross-validation **grouped by card** must beat
anchored by more than one standard error.

### What the first run found (2026-08-01, 1,114 ratings, 600 usable)

The run **halts** rather than fitting: the anchored model scores 0.869 nats
against a base-rate constant's 0.655. A model with the whole event history in
front of it that loses to a single number has a problem no weight tuning fixes,
so the harness reports and stops (`--force` fits anyway, for diagnosis, and
still never adopts).

Three distinct causes were found, in order of how much they mattered.

**1. A card's own audio prompt was reinforcing it before its grade.** The
reviewer writes a `ReviewAudio` encounter when it reads the card word aloud,
timestamped a median of **4.0 s** before the rating, so it sorted ahead of the
rating and reset the card's forgetting clock to "just now". 95 of the 97 reviews
the model called at ~95% confidence had their audio played seconds earlier; the
user recalled 28% of them. This is not the label leaking — it is the model
treating *being prompted* as evidence of memory. `Deck::fold` now drops a
`ReviewAudio` encounter that falls within `PROMPT_AUDIO_WINDOW_MS` before a
rating of the same lemma, exactly as the paired `review_comprehension` /
`review_production` encounters were already dropped. Playback outside a review
is still real listening exposure and still counts. **Log-loss 1.243 → 0.869 from
this fix alone**, and `review_audio`'s χ² fell from 174.8 to 0.00 — proof the
weight had been patching a leak rather than measuring memory.

**2. The seed dominates, and it was ~7× too high.** Stability at review time is
0.49 days at p25, median AND p75 — the seed, unmoved. Passive encounters cluster
in time, each moves the anchor nearly to now, so the next sees `r ≈ 1` and
`stability_increase → 1`; FSRS's spacing effect working as designed leaves the
depth weights close to **inert**. The seed was hard-coded to
`initial_stability(1)` — the model asserting that hearing a word once leaves it
as strong as failing a review of it does. It is now the eleventh fittable
parameter. Freeing it moves cross-validated log-loss 0.869 → 0.756 (5.2 SE) and
calibrates first ratings almost exactly (predicted 0.384, observed 0.411). It
lands on the **floor of its range**, so this is a direction, not a number.

**3. Passive exposure count does not predict recall in this dataset.** The blunt
check, with no model involved — observed recall against prior encounters, first
ratings only:

| encounters | n | observed recall |
| --- | --- | --- |
| 0–2 | 237 | 0.422 |
| 3–4 | 144 | 0.403 |
| 5–7 | 26 | 0.423 |
| 8–12 | 9 | 0.333 |
| 13–20 | 4 | 0.250 |

Flat, across the three well-populated buckets that hold 97% of the data. This is
the assumption the whole depth-weight scheme rests on, and on this evidence it
does not hold at the exposure volumes observed. Read it with its caveats: one
user, 421 observations, a sample **selected by the scheduler's own urgency
ranking**, and almost no coverage above 7 encounters. It is a reason to
instrument the question properly, not to conclude that immersion does not work.

**What is left.** After the seed fit, first ratings (421) improve 0.847 → 0.686
while repeat ratings (179) are untouched at 0.920 — as they must be, since
`apply_review` discards the seed the moment a card is first graded. That residual
belongs to the pre-trained FSRS-17 vector, which SV-23 does not refit. And the
fitted model is now well *calibrated* without being *discriminative*: it predicts
the right average and cannot say which words you will know, which is what the
flat exposure table above predicts it would do.

## The exploration slice (SV-23)

**10%** of every session (`EXPLORATION_SHARE`) is drawn uniformly from the whole
reviewable vocabulary instead of by urgency — including words the model is
confident about, which urgency ranking would never surface.

This deliberately makes scheduling slightly worse, and it is worth it. Every
other rating in the log was produced by a card the scheduler chose, using
urgency computed from the very memory state the rating is then used to check.
That closed loop is self-reinforcing: a class of words the model wrongly
believes is known simply stops being asked about, so the evidence that would
correct it never arrives. Sampling bias does not shrink with n, so no amount of
waiting fixes it — only a sample drawn independently of the model's beliefs
does. It is the standard exploration slice from bandit problems.

- Today's eligible lemmas are **withheld from urgency ranking**, and the quota is
  filled uniformly from them. Cost: on any given day 10% of the vocabulary is
  invisible to urgency, delaying a genuinely urgent word by ~1 day if it happens
  to be eligible.
- Eligibility rotates **daily** (the session seed is `epoch-day ⊕ user-hash`), so
  nothing is permanently excluded.
- Exploration cards sit at the **end** of the returned session.
- How a card was chosen is **recorded** on the rating (`review_events.selection`),
  not recomputed. See [`docs/database/review_events.md`](../database/review_events.md)
  for why.

Until that slice is large enough to fit against on its own, every number the
trainer prints describes the words the scheduler chose to ask about. The trainer
says so, loudly, in its dataset section.

## Future work

1. **Exact urgency EV.** `benefit(E[T_alt])` ≠ `E[benefit(T_alt)]` (Jensen's inequality — benefit is nonlinear in T). The exact version integrates benefit over the uniform wait distribution (0, B/throughput]; the point estimate at B/(2·throughput) is the accepted v1 simplification. **Moot for selection since SV-45** — the score no longer uses `T_alt` — but still applies to the legacy `urgency()` that endpoints keep reporting. (Linear: backlog issue.)
2. **Selection is greedy one-step.** The SV-45 score models no future review at all: its counterfactual is "not reviewed", so it over-values the present review for a card that would have been reviewed again anyway. Full multi-step optimisation is a restless-bandit problem and is not tractable per request — Anki and FSRS are greedy for the same reason — and every figure quoted for the new score comes from running the *policy* forward for 90 simulated days, so the myopia is already priced into the measured outcomes. Revisit only with a cheap approximation in hand.
3. **The horizon is a point mass.** `E_T[R(T)] = ∫ R(t)·f(t) dt`; the endpoint measure is `f` = a point mass at `H`, an integral over the window is `f` = uniform. The point mass is the claim that the learner cares about knowing the word at a definite horizon rather than about comprehension accumulated along the way. If that ever softens it is a change to `f`, not a redesign.
4. **Recalibrate retrievability.** The 2026-08-24 refit showed the memory model is badly over-confident and monotone: in the four largest calibration buckets it predicts 0.652 / 0.745 / 0.849 / 0.954 where observed recall is 0.401 / 0.482 / 0.502 / 0.570. The ORDERING is real and usable — which is what scheduling consumes — but the probabilities are not, and `review.glossThreshold` thresholds one of them, so words recalled half the time are being treated as known and left unglossed. A monotone recalibration (Platt/isotonic) fitted on that table would fix glossing without touching the fold, the ordering, or the event log. Probably the largest user-visible win available here.
5. **Refit `passive_seed_stability`.** Shipped at 0.02, adopted from 421 observations where the likelihood was flat below ~0.015. The 2026-08-24 run puts it at 0.166 with χ² 1094 — the single most identifiable parameter in the model. NOT adoptable as a one-line change: that value comes from a joint fit in which the bare weights were simultaneously driven to zero, so taking the seed alone (while encounters still add 0.20 each) yields a combination nobody has evaluated.
6. **A possible trainer bug.** In the same run `crossFromProduction` was reported FREED — 1.000 → 0.048, χ² 10.54 — on a **support of 0**. A parameter no example informs should not be identifiable; either the support accounting is wrong or the likelihood is picking up a degeneracy. Worth resolving before that row is trusted.
7. **Refit the encounter model at the horizon it is used at.** `K` is fitted at 14 days and consumed at 90; the log was 32 days deep. Once it passes 90, refit and re-check the constant-dispersion assumption directly.
8. **Context-aware per-pair glossing.** If the exposure-weighted proficiency aggregate misbehaves (e.g. a dominant sense masks a weak one that the current context actually uses), switch the glossing decision to: translate every candidate word at gloss time, match the context's translation to its sense pair, and gloss on **that pair's** proficiency. (Linear: backlog issue.)
9. **Context-aware fallback gloss generation.** Session-time generated glosses are context-free (the cloud stores no line text for watch encounters — transcript snippets are sensitivity-tiered). A future enhancement could source context from the daemon's episode sidecars on desktop.
