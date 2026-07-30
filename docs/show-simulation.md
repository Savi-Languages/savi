# The show-selector simulation (SV-30)

> Given a show season's subtitles and your current word state, predict what
> watching it would do to your vocabulary — before you commit to the show.
> This page specifies the algorithm implemented in
> `crates/savi-core/src/simulate.rs` (`simulate_show`) and the helpers it adds
> to `review.rs`. The serving endpoint is
> [`POST /v2/shows/simulate`](cloud-api/post-shows-simulate.md); the scheduling
> model it builds on is [`review-algorithm.md`](review-algorithm.md).

## Inputs

- **The deck** — the user's current FSRS state, folded from their real event
  history exactly as every review route folds it (`Deck::fold`). Nothing about
  the simulation is stored back into events; results tables are derived and
  deletable.
- **The corpus** — one `EpisodeCorpus` per episode, in season order:
  - `lemmaCounts`: analyzer-reportable lemma → occurrence count (from the
    subtitle cues, same `reportable_lemmas` seam every ingest route uses);
  - `tokenCount`: RAW whitespace tokens, function words included;
  - `speakingMs`: overlap-merged cue time (`subtitle::speaking_time_ms` — no
    padding, no gap-joining, silences excluded);
  - `runtimeMinutes`: TMDB episode runtime.
- **Params** — `reviewsPerDay` (words/day; the prefill comes from the user's
  measured review throughput), `viewMinutesPerDay` (show RUNTIME watched per
  day), `watchGlossed` + `glossThreshold` (see *Glossing* below), `nowMs`
  (day-0 instant; core takes it as input and never reads a clock), `seed`.

## The day loop

Episodes are attributed to days by cumulative runtime at `viewMinutesPerDay`
per day — an episode belongs to the day its cumulative runtime *finishes*, so
`simDays = ceil(totalRuntime / viewMinutesPerDay)` and an episode longer than
the daily budget lands days later.

After the last episode, **both runs continue reviews-only for
`SETTLE_DAYS = 60` more days** before anything is counted. This is the
metric's accounting horizon, not part of the viewing plan (`simDays` stays
the viewing window). Without it the gain metric was degenerate in the field:
a brand-new word seeds at ~half a day of stability and cannot reach the
21-day line inside a one-or-two-week viewing window — weak cards also rank
below the backlog in urgency, so with a real review habit they aren't even
selected until the backlog clears — which reported ~0 gains whenever reviews
were on. The show's real contribution is the words it feeds INTO the review
pipeline; the settle period lets the pipeline finish the job in both runs,
while the counterfactual (which never met the show's words) keeps the credit
honest. A fixed horizon also keeps seasons of different lengths comparable:
the metric reads "words this show adds to Known within ~two months".

Two decks run through the same loop:

- **combined** — reviews + watching (watching stops at `simDays`);
- **counterfactual** — the same reviews only, never any watch encounter.

Each simulated day `d` (instant `t_d = nowMs + d·DAY_MS`):

1. **Review session** (both runs, identical sizes and seeds). The session size
   comes from a carry accumulator over `reviewsPerDay` (12.5/day alternates
   12/13). Selection is `assemble_session` over the FULL deck — the exact
   urgency ranking, backlog-based `t_alt`, and seeded vicinity shuffle the
   real reviewer uses, with the same proper-noun exclusion seam. The day seed
   is `mix64(seed ^ d)` (sequential raw seeds alias in the xorshift shuffle).
   For each selected word, each presentable sense (≤ `SENSE_CAP`) receives the
   **expected-value review** `apply_expected_review`:
   - first graded review (`reviews == 0`): the r-weighted blend of the Good
     and Again *initial* states — mirroring `apply_review`, which REPLACES
     encounter-seeded state on first grade;
   - otherwise: `S ← r·S_success + (1−r)·S_lapse`
     (`expected_post_review_stability`, pre-update difficulty) and
     `D ← r·next_difficulty(D, Good) + (1−r)·next_difficulty(D, Again)`;
   - anchor reset and `reviews += 1` as in a real review, plus the fold's
     cross-direction production touch (weight `cross_from_comprehension`).
2. **Watching** (combined run only). For each episode watched on `d`:
   - **known-% accumulates FIRST**: `num += count · recall_probability(lemma,
     t_d)`, `den += count` over the episode's lemma counts — recall at the
     moment of watching, before the episode's own exposure credit;
   - then every occurrence applies an exposure. **Glossing** (`watchGlossed`,
     default on — the extension's posture): decided PER OCCURRENCE exactly as
     real watching decides it — recall below the user's
     `review.glossThreshold` (default 0.8) at that instant → a **Glossed**
     exposure (`apply_glossed_exposure`: `glossed = 0.10` weight, full anchor
     reset, no retrievability discount — the meaning was handed over, restudy
     is certain); at/above the threshold, or with glossing off → a **Bare**
     one (`apply_watch_exposure`: `bare = 0.20` scaled by retrievability,
     partial anchor move). A word glossed early in an episode can cross the
     threshold and arrive bare later. Repeats at the same instant self-damp
     through the anchor rules + the FSRS spacing effect, so within-episode
     repetition needs no extra rule.

## Outputs

- **`knownRatio`** — `num / den`: token-weighted expected UN-glossed recall
  over the season, over *reportable* tokens only (function words carry no
  tracked state; the raw-token WPM below deliberately uses a different
  count). The metric's definition is the same whichever way `watchGlossed` is
  set — it always measures natural comprehension — but its READING differs,
  which is why the watchlist labels the choice on the row: a glossed show is
  ~fully comprehensible and the ratio measures cognitive load (enough
  naturally-recalled words that the mind isn't overloaded); an unglossed show
  stands or falls on it. The glossing switch does change the number
  *indirectly*, through the learning dynamics: glossed restudy resets
  anchors, so later episodes read higher.
- **`gained`** — the show's attributable vocabulary gain:

  ```text
  gained = (known(combined) − known(start)) − (known(cf) − known(start))
  ```

  intersected with the corpus lemma set and the proper-noun exclusion, and
  counted at the END of the settle period. The exclusion has TWO sources:
  the deck's capitalization history (`is_probable_proper_noun`, for words
  the user has captured) and the corpus's own mid-cue case tally (≥3
  non-cue-initial occurrences, >80% capitalized) — the show's cast, which
  the deck has never seen; without the latter, character names were the top
  off-list "gains" in the field. Excluded lemmas are never reviewed, never
  in the known-% accumulator, never seeded, never gained. `known` is `known_lemmas`: every
  presentable comprehension sense at stability ≥ 21 days
  (`MATURE_STABILITY_DAYS` — Anki's maturity line and the bar the rest of
  savi already calls Known). Subtracting the counterfactual removes words
  your reviews would have matured anyway, so two shows can be compared on
  what *they* contribute. Each gain carries its governing-sense end
  stability; the cloud tags gains with frequency band and supersense
  (Spanish only) for the distribution panel.
- **`seeded`** — the pipeline-entry companion number: corpus lemmas with no
  prior card at all (exclusions filtered) — the new words the show
  introduces into the review queue, of which `gained` is the subset predicted
  to mature within the horizon.
- **The recall-delta pair** (`newRecallDelta` / `reinforcedRecallDelta`,
  served per runtime hour as `newPerHour` / `reinforcedPerHour`) — the
  **headline** since v0.37.0 (the re-watch fix, 2026-07-30). At the horizon
  (end of settle, the same instant in both runs), sum over every
  comprehension-ladder lemma — the WHOLE deck, not just the corpus — of
  `P(recall | combined) − P(recall | counterfactual)`, in expected-word
  units, split by start state:
  - **New** — lemmas with no card at start (only watching seeds cards, so
    these are always corpus words). A word ending at 55% recall that the
    counterfactual never met contributes +0.55.
  - **Reinforced** — lemmas already on the ladder. Carries the re-watch's
    real value: learning-state words refreshed by watching but never drawn by
    reviews cross no threshold, so `gained` is blind to them, while the
    recall delta counts the partial progress continuously. Also carries the
    (signed) **displacement** term from off-corpus lemmas: sessions rank the
    whole deck, so a vocabulary-dense new show's seeded words crowd backlog
    words out of review slots — mature-in-cf-only words are a real cost the
    old corpus-restricted positive-only `gained` silently dropped
    (`offCorpusRecallDelta` exposes the slice for diagnostics; it is not
    persisted).

  Why not "gains minus losses"? The baseline decay of an unrefreshed backlog
  happens under EVERY show choice (it's in both runs), so it cancels — which
  is what keeps the number positive in practice — and charging show A the
  reinforcement show B would have provided depends on which alternative you
  name; opportunity cost lives in comparing rows, not inside one row's
  number. The structural requirement is only that each row's number be
  complete: `new + reinforced` is, where `gained` under-credited re-watches
  (sub-threshold progress discarded) and over-credited new shows
  (displacement dropped). `gained` stays as the discrete "expected to reach
  Known" set behind `gainedCount` and the distribution panel. Lemmas are
  sorted before the float summation — HashMap order varies per instance and
  float addition is order-sensitive, which would break byte-identical re-runs.
- **`wordsPerMinute`** — raw tokens ÷ merged speaking minutes. Speaking time,
  not runtime: silences don't dilute the number, so a dense show reads fast
  even when it is half quiet.
- The cloud computes **gain per hour** as `gained / (Σ runtimeMinutes / 60)` —
  RUNTIME hours (re-watches vary per person; runtime doesn't).

## Determinism

Same deck + corpus + params ⇒ byte-identical outcome: `nowMs` and `seed` are
inputs, corpus iteration follows input order, the only randomness is the
seeded vicinity shuffle, and the gain list is sorted before returning. This is
what makes "Re-do simulation" meaningful — a changed result reflects changed
word data or algorithms, never noise.

## Cost

Per day: one `assemble_session` per run (O(|deck| log |deck|)) plus the day's
occurrence counts. Two runs over `simDays ≈ ceil(runtime/budget)` days ≈ a few
million float ops for a 20k-lemma deck and a full season — well under a second
in Rust. This is why the issue's dis-preferred static estimation (project from
current Recall/Stability without a day loop) was NOT taken: the full
simulation is affordable, and it is the only way review scheduling, retention
decline, and watching interact honestly.
