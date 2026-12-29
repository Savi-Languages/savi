# Target words: what to pay attention to in *this* episode

> Original design from September 2026. For current behavior, check the
> [episode targets API](../cloud-api/get-episode-targets.md) and the implementation.
>
> Given an episode the learner is about to watch (or has just watched) and
> their current word state, decide which words are worth their attention —
> and put that decision where the learning happens: before, during, and after
> watching. Builds on [`show-simulation.md`](show-simulation.md) (the corpus and
> deck it reuses) and [`review-algorithm.md`](review-algorithm.md) (the scoring
> it is a re-scoping of).

## The ask

"I have a list of words I know in Anki. Whenever I watch any show, I want the
AI to decide what words I should pay attention to and learn from that show."
And: make it scale beyond one learner.

## What already exists (the pieces, not the loop)

| Piece | Where | What it gives us |
|---|---|---|
| Anki seed import | `savi-daemon/src/anki/seed.rs` (AnkiConnect `notesInfo`/`cardsInfo` → `anki_seed` events) | The learner's existing known words, in the event log |
| Per-lemma state | `savi-cloud/src/lemma_state.rs`, `deck_cache.rs` (`Deck::fold`) | Known / learning / new per lemma, with FSRS S, D, R(t) |
| Frequency bands | `savi-cloud/src/frequency.rs` (Nation-style) | How generally useful a word is |
| Semantic domains | `savi-cloud/src/supersense.rs` | What *kind* of word it is |
| Episode corpus | `EpisodeCorpus` (`lemmaCounts`, `tokenCount`, `speakingMs`) via the `reportable_lemmas` seam | The episode's vocabulary, lemmatized per language |
| Proper-noun exclusion | deck capitalization history + corpus mid-cue case tally | Cast names never become "targets" |
| Show simulation | `simulate_show` → `POST /v2/shows/simulate` | Known-% and attributable gain for a whole season |
| Capture pipeline | extension → daemon → Drive; heard encounters → FSRS | Every watched episode's transcript, and proof of what was heard |
| Mining | `savi-mine-line` | A card with the heard line, audio clip, screenshot, AI enrichment |

Nothing here is missing. What is missing is the **loop**: corpus × deck → a
short list → surfaced while watching → fed back.

## Design

### 1. The episode profile (global, computed once)

An episode's `EpisodeCorpus` is **learner-independent**: *Black Forceps S01E08*
has the same lemma counts for everyone. Compute it once per episode identity
(captured subtitles; OpenSubtitles when the episode has not been captured yet,
exactly as the simulation does today) and cache it keyed on the subtitle
content hash. The per-language analyzer does the lemmatizing (MeCab-family
for `ja`, the Spanish lemmatizer for `es`) — per CLAUDE.md, analyzers are
chosen per language, never a fake-generic layer.

Add to the corpus what selection needs and the simulation does not:

- **first-occurrence position** per lemma (cue index / ms) — for the
  "coming up" framing and for in-episode ordering;
- **one example cue** per lemma (the shortest cue containing it) — the LLM
  step and the pre-watch card need a line, not a count;
- **POS** from the analyzer — interjections, onomatopoeia and fillers are
  filtered before scoring (the proper-noun seam already handles names).

**Where it is built — the decision.** The deck lives in the cloud; a
captured episode's subtitles live on the daemon and never reach the cloud
(transcript tier). Either the daemon builds the profile and posts an
aggregate (counts are harmless; *example cues* are transcript snippets, so
they ride the snippet toggle), or the cloud fetches the episode's subtitles
from OpenSubtitles by `(tmdb_id, season, episode)` — the path the simulation
already takes. **v1 takes the OpenSubtitles path**: nothing new crosses the
boundary, and it covers episodes never captured. Episodes with no TMDB
resolution or no OpenSubtitles file get no targets in v1; captured-track
profiles are a follow-up gated on the snippet toggle.

This is the expensive part, and it is shared: a thousand learners of one show
cost one profile. Privacy: a lemma-count table is an aggregate with no
sentences in it; the example cue is a single subtitle line of a published
work. Profiles derived from OpenSubtitles are public data; profiles derived
from a learner's *captured* track carry the same tier as that transcript and
are only ever shared at the aggregate level above.

### 2. Selection is a score, not a prompt

For each corpus lemma `L` the learner has not matured (not in `known_lemmas`),
at the planned watch instant `t`:

```text
benefit(L, E) = count_E(L) · (1 − recall_probability(L, t))
```

— the expected number of occurrences in the episode the learner would *not*
understand without study. This is SV-45's expected-comprehension value term
re-scoped from the review backlog to one episode's tokens; the same
`recall_probability` the simulation's known-% accumulator uses, so a word at
40% retrievability (half-known) outranks an equally frequent stranger only to
the extent the numbers say so.

Then weight it:

```text
score(L, E) = benefit(L, E) · usefulness(L) · imminence(L)
```

- **usefulness(L)** — the Nation frequency-band prior (rank → a monotone
  weight, e.g. band 1 ≈ 1.0 down to off-list ≈ 0.4). Prefers words that are
  frequent in the *language*, not just in this drama; an off-list word that
  dominates one episode still ranks, just lower.
- **imminence(L)** — 1 for this episode; for a study list spanning a season,
  decays by how many episodes away the next occurrence is (a word that is
  in tonight's and tomorrow's episode is worth more than one in the finale).

**Defaults** (constants to tune, not magic): `usefulness` by frequency band
1 → 1.0, 2 → 0.9, 3 → 0.8, 4 → 0.7, 5 → 0.6, off-list → 0.4;
`imminence(L) = 0.7^k` with `k` = episodes until the next occurrence (0 for
this episode; 1 everywhere in M1); candidates 40; list 12 (min 8, max 15).

Exclusions are the simulation's exactly: proper nouns (both seams), and the
analyzer's non-reportable tokens. `known_lemmas` uses the same
`MATURE_STABILITY_DAYS` line the rest of savi calls Known.

The result is a ranked candidate list of ~40 with scores, counts, an example
cue, band and supersense. Deterministic, cheap (one pass over the corpus
against the cached deck), and explainable — each row can say *why* ("appears
7× in this episode, you last saw it at 38% recall, band 2").

### 3. The AI decides — from the shortlist, once per (learner, episode)

Ranking is not the LLM's job; **judgment and enrichment** are. One batched
call per (learner, episode), input = the top ~40 candidates with score,
count, example cue, band, supersense, the learner's level (from their band
coverage — "knows 640 of the 900 commonest") and the show's genre:

> Pick the 10–15 worth this learner's attention for this episode. Drop
> anything that is noise in context (a name the case tally missed, a
> transcription artifact, dialect spelling of a word they know). For each,
> a one-line reason, a gloss *in this episode's sense*, and a reading.

Output is JSON, validated, and **cached** under
`(user, episode profile hash, deck version)`, where
`deck version = "{PROJECTION_VERSION}:{max_seq}"` — `lemma_state.rs`'s
existing code-version constant plus the user's ingest cursor (what
`POST /v2/events` returns). Any new event invalidates the pick; a code
change invalidates every pick. Rules-only fallback (top-12 by score with
dictionary glosses) when the AI is unavailable — the same `unavailable`
posture the hover popup and study panel already use, and the same
"never cache a failure" rule.

Cost model: one call per learner per episode, at capture time or on the
watchlist, never on the hover path. Nothing per word, nothing per hover.

### 4. Surface it where the learning happens

- **Pre-watch card** — "10 words to listen for in this episode", with the
  reason line and the in-context gloss. Pre-teaching vocabulary before a
  listening task is one of the better-supported comprehension interventions,
  and it fits the SDT posture: the learner *chooses* to prime, and each row
  can be dismissed ("I know this" / "not this one" — both are events, below).
  Lives in the extension (a card over the player before playback, opt-in
  per show) and in the re-listen episode view.
- **During** — target words get their own highlight in the subtitle overlay.
  Note the overlay renders cues as plain text today (the hover box is drawn
  on demand from a caret hit-test), so this is a **decoration pass** —
  tokenize the cue through the already-cached tokenizer and wrap target
  tokens — not a CSS class; the re-listen transcript, which does colour by
  status, gets the class. Noticing is the mechanism: when the word is spoken,
  the learner is primed to catch it, and the hover popup already gives the
  meaning.
- **After** — targets the learner actually **heard** (a heard encounter
  exists for the line) are mined automatically through `savi-mine-line`,
  with that line, its audio and screenshot — the card writes itself. Targets
  never heard (skipped scene, stopped early) stay on the list for the next
  episode via imminence.
- **Re-listen** — the same highlight in the player, so passive listening
  reinforces the same short list rather than the whole episode.

### 5. Data model — projections, plus two new events

Per the event-log rules, the target list is a **projection** — computed from
the deck (events) and the profile (content), cached, never synced. What IS
appended, client-UUID and idempotent like everything else:

- `target_accepted { lemma, episodeId }` — the learner kept it on the list
  (implicit on "start watching" with the card open; explicit on tap);
- `target_dismissed { lemma, episodeId, reason: known | not-this }` —
  `known` is a strong signal and applies the same treatment as a manual
  mark-known; `not-this` suppresses the lemma for this show only.

Both ride the existing **`actions` stream** as new `ActionKind`s
(`target_accepted`, `target_dismissed_known`, `target_dismissed_not_this`)
with `source = "episode:{tmdb_id}:S{s}E{e}"` — a new *kind* touches nothing
in the outbox, the drain, or ingest; a new *stream* would touch all three.
Both feed the fold: a dismissal-as-known adjusts the deck (and therefore every
later score), a `not-this` is a per-show suppression list read at selection.
No in-place mutation anywhere.

### API sketch

```text
GET  /v2/episodes/{tmdb_id}/{season}/{episode}/targets?lang=ja
                                                   → { profileHash, deckVersion,
                                                      targets: [{ lemma, reading, gloss,
                                                      reason, count, firstAtMs, exampleCue,
                                                      band, supersense, score }],
                                                      source: "ai" | "rules" }
POST /v2/events  (target_accepted / target_dismissed — the existing route)
GET  /v2/shows/{tmdb_id}/season/{n}/targets         → per-episode lists with
                                                      imminence across the season
```

Episode identity is the TMDB triple in v1 (captured platform ids resolve to
it through the watched-show mapping the show selector already keeps).
The daemon relays `GET …/targets` for the extension exactly as it relays the
other cloud reads (it holds no cloud credential; the account JWT rides the
`X-Savi-Account` header per the auth decision doc).

## Why this scales

1. **The expensive part is global.** Profiles are per episode, shared by
   every learner of that show, keyed by content hash. Leon watching the same
   series pays nothing.
2. **The per-learner part already exists.** The deck fold is cached and
   persisted (`deck_cache`, `lemma_state`); selection is one pass over the
   corpus against it.
3. **AI is one cached call per (learner, episode)** with a deterministic
   fallback — no fan-out, no per-word calls, no coupling to provider uptime.
4. **Per-language analyzers, language-agnostic scoring.** Adding a language
   adds a profile builder, not a scoring rewrite.
5. **Batch, behind the `enqueue(job)` seam**: profile + targets are computed
   when an episode is captured or added to the watchlist — never on the hover
   path, never on the capture path (capture must not block on network).

## What this is not

- Not a replacement for the review queue: targets are *pre-teaching* and
  *noticing*; retention is still FSRS's job through the normal encounter and
  review flow.
- Not gamified: no streaks or points for "targets hit"; the card shows what
  was heard, the learner decides what that means.
- Not a per-hover LLM feature: the AI step is offline, once, cached.

## Open questions for the builders

1. **List size and framing.** 10–15 per ~45-minute episode is a guess; the
   learning-science lens should say whether fewer, pre-taught deeper, beats
   more. (The research report's pre-teaching findings apply here.)
2. **Weighting of half-known words.** The benefit term naturally prefers
   words at low recall; should a word at 85% recall (nearly there) get a
   *bonus* as a cheap win, or is "cheap win" exactly the trap?
3. **Auto-mining consent.** Mining heard targets automatically writes cards
   without a tap — right for savi's own SRS, but for Anki it changes the
   learner's deck unasked. Proposal: auto for savi review, opt-in for Anki
   export.
4. **Season vs episode.** The season-level list (imminence across episodes)
   is the better study plan; the episode list is the better card. Ship the
   episode list first (M1) and derive the season view from it (M3).

## Milestones

- **M1 — the list** ([#50](https://github.com/Savi-Languages/savi/issues/50)). Profile extensions (first-occurrence, example cue, POS),
  the scorer, the cached AI pick with rules fallback,
  `GET /v2/episodes/{id}/targets`, the pre-watch card in the re-listen
  episode view. Anki seed as-is.
- **M2 — the noticing** ([#51](https://github.com/Savi-Languages/savi/issues/51)). Target highlighting in the subtitle overlay and the
  re-listen player; the pre-watch card in the extension; automatic mining of
  heard targets into savi's review (Anki export opt-in).
- **M3 — the loop** ([#52](https://github.com/Savi-Languages/savi/issues/52)). `target_accepted` / `target_dismissed` events and their
  fold effects; season-level lists with imminence; the watchlist reads
  "words this show would teach you" from the same profiles.
