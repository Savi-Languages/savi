# The Savi review algorithm (SV-20): modified FSRS

> Implementation: `crates/savi-core/src/review.rs`. Serving: `crates/savi-cloud/src/routes.rs` (`/v2/review/*`, `/v2/words/{lang}/proficiency`). Confirmed with the founder 2026-07-25/26.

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

| Event | w | Anchor reset | Difficulty |
| --- | --- | --- | --- |
| bare encounter | **0.20 · R** | **partial** — anchor moves toward now by fraction R | unchanged |
| inline-gloss encounter | 0.10 | full | unchanged |
| hover-gloss encounter | 0.20 | full | +25% of the "Again" step (weak evidence of failed retrieval) |
| comprehension review → production pair | 0.50 | full | unchanged |
| production review → comprehension pair | 1.00 | full | unchanged |

Explicit ratings apply the full FSRS update. Sense attribution: labeled encounters reinforce **their** pair; bare encounters reinforce all pairs of the lemma. Receptive encounters reinforce both directions (documented simplification).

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

## Modification 3 — urgency-based session selection

With a capped session, "due" matters less than "what loses the most if skipped":

```
benefit(t)  = R(t)·S_success(S,D,R(t)) + (1−R(t))·S_lapse(S,D,R(t))   // expected post-review stability
urgency     = benefit(now) − benefit(T_alt)
T_alt       = now + backlog / (throughput · 2)
```

- `T_alt` is the **expected** wait under random selection without replacement (uniform position in a backlog of B → E[wait] = B/(2·throughput); founder-verified). It deliberately breaks the circularity of "urgency depends on selection depends on urgency" — one shared T_alt keeps the *ranking* consistent, which is all selection needs.
- `backlog` = candidate words whose weakest sense has R < 0.9; `throughput` = trailing 14-day reviews/day, cold-start **20**.
- Word urgency = max over its senses. Selection takes the top-N; candidates within ±5% of the cutoff urgency are seed-shuffled (per user+day) so near-ties rotate instead of starving.
- This reproduces the issue's motivating example: hover-glossed-yesterday (low S, R falling fast, huge stability gain available now) outranks seen-two-weeks-ago-reinforced-4× (high S, nearly flat benefit curve). Verified by `issue_example_fresh_hover_beats_old_reinforced` in `review.rs`.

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

`Deck::fold` + `assemble_session` are pure: callers pass `now_ms` and the shuffle seed. The cloud seeds with `user-hash ⊕ epoch-day`, so a session is stable within a day and rotates across days.

## Future work

1. **Train the implicit weights from our own data.** Every explicit rating is a ground-truth observation of predicted-R vs actual recall. Fit the ~5 implicit weights (including the bare ceiling, whose crossover against glossed currently falls out of a hand-set number rather than being chosen) by minimizing log-loss of predicted R against observed review outcomes — well-posed at personal-tool scale, unlike refitting the full 17-weight FSRS vector. (Linear: backlog issue.)
2. **Exact urgency EV.** `benefit(E[T_alt])` ≠ `E[benefit(T_alt)]` (Jensen's inequality — benefit is nonlinear in T). The exact version integrates benefit over the uniform wait distribution (0, B/throughput]; the point estimate at B/(2·throughput) is the accepted v1 simplification. (Linear: backlog issue.)
3. **Context-aware per-pair glossing.** If the exposure-weighted proficiency aggregate misbehaves (e.g. a dominant sense masks a weak one that the current context actually uses), switch the glossing decision to: translate every candidate word at gloss time, match the context's translation to its sense pair, and gloss on **that pair's** proficiency. (Linear: backlog issue.)
4. **Context-aware fallback gloss generation.** Session-time generated glosses are context-free (the cloud stores no line text for watch encounters — transcript snippets are sensitivity-tiered). A future enhancement could source context from the daemon's episode sidecars on desktop.
