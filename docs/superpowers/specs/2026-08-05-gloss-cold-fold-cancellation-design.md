# Gloss cold-fold cancellation — design

> **Design decision at the time.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../../README.md#which-docs-to-use)

**Date:** 2026-08-05
**Branch:** `fix/gloss-cold-fold-cancellation` (both `savi` and the `asbplayer` fork)
**Status:** approved, pending implementation plan

## Problem

After a `savi-cloud` restart, `POST /v2/gloss` fails for every subtitle line and never
recovers. `POST /v2/ai/translate` keeps working throughout, which made the cloud look
healthy and sent the first two rounds of diagnosis in the wrong direction.

Measured against a local cloud on `--db` (real Supabase), signed in as the founder:

| call | cache state | wall time |
| --- | --- | --- |
| `POST /v2/gloss` #1 | cold | **21.88 s** |
| `POST /v2/gloss` #2, same line | warm | 1.86 s |
| `POST /v2/gloss` #3, different line, fresh words | warm | 3.32 s |

The responses are correct in every case — lemmas resolve, `skip: "known"` is applied,
only one or two words per line survive to be labelled. Translation accounts for 1–3 s
of the warm times. The remaining ~19 s is the Level-2 fold.

## Root cause

`POST /v2/gloss` calls `routes::projections()` on every line. `POST /v2/ai/translate`
never does. That is the whole asymmetry.

`projections()` performs its build — builder lock, `lemma_state` restore, delta,
full fold, `deck_cache.put` — inline in the request future. So:

1. The extension aborts the fetch at 8 s (`FETCH_TIMEOUT_MS`, `cloud-client.ts`).
2. The aborted fetch closes the connection; axum drops the handler future mid-fold.
3. `deck_cache.put` never runs. The cache stays empty.
4. The next line restarts the ~20 s fold from scratch and dies at 8 s again.

A livelock: no request is ever allowed to live long enough to warm the cache that
would make every subsequent request fast. Confirmed by the founder's network trace —
110 s of unbroken failures with zero recovery, which is only possible if no fold ever
completed.

`deck_cache.invalidate_user` only marks a key dirty without dropping its deck, so an
outbox drain stays cheap. It is specifically an **empty memory** — a process restart,
or a Cloud Run cold instance — that triggers this.

Raising the timeout was considered and rejected. The cap answers two questions with
one number: "how long is this label still worth waiting for?" (a subtitle line's
lifetime, a few seconds) and "how long until the server can answer at all?" (~20 s,
once). No single value serves both. Raising it would also require moving a second,
outer cap — `TRANSLATE_TIMEOUT_MS = 10000` in `gloss.ts`, applied via `Promise.race`
around the `sendMessage` — which would otherwise still kill the request at 10 s.

## Design

### B — Cancellation-safe fold (`savi-cloud`)

Split `routes::projections()`:

- The function keeps the cheap fast path: the `deck_cache.get` hit. This is the
  overwhelmingly common case and must stay allocation-light.
- On a miss it moves the build into a `tokio::spawn` and awaits the `JoinHandle`.

Dropping a `JoinHandle` detaches its task rather than aborting it, so the fold runs to
completion and publishes even when no one is left waiting. The request that walked
away pays nothing; the next one finds a warm cache.

Two details:

- The builder lock moves **into** the task along with the rest of the build, so it
  is held by the work rather than the request. Because the whole function moves,
  the lock and its guard stay in one future frame and the existing borrowed
  `.lock().await` still compiles — no `lock_owned()` needed.
- `JoinError` (a panic inside the fold) maps to an internal `ApiError` rather than
  silently poisoning the slot.

Concurrency is unchanged. The single-flight lock plus the post-lock double-check still
yields one fold per `(user, lang)`. During a cold window a handful of abandoned
requests each leave a task parked on the lock; they wake, find the published fold, and
exit. Bounded by request rate and cheap.

### C — Warm at bind

#### C1 — New endpoint: `POST /v2/words/{lang}/warm`

Authenticated like every other `/v2` route. The handler is
`projections(&state, &user, &lang).await?` — the same call `get_words_buckets` makes,
which is the intended code reuse — followed by a small diagnostic response instead of
a lemma map:

```json
{ "ok": true, "cached": false, "lemmas": 4213, "foldedAtMs": 1785903700039 }
```

Field sources: `cached` comes from a `deck_cache.get` probe taken *before* the
`projections()` call, `lemmas` from `projections.aggs.len()`, and `foldedAtMs` from
`Projections.folded_at_ms`. Serialised camelCase via serde rename, matching every
other cloud response.

`cached` reports whether the slot was already warm on arrival, so "is the cold start
fixed?" is answerable by looking rather than guessing.

It lives in the `words` namespace rather than under `gloss` because the projection it
warms is shared by review, stats and words. POST rather than GET because it performs
work and must not be cached by anything in between.

#### C2 — Extension calls it at bind

`SaviGlossController.start()` fires the warm call for the target language and discards
the result, purely to trigger the fold before the first subtitle needs it. Requires a
new `savi-warm-projections` message, a background-handler case, and a `warmProjections`
function in `cloud-client.ts` alongside the existing cloud calls.

Fire-and-forget: with B in place, a warm call aborted at 8 s still leaves a completed
fold behind. A failing warm call must never disable glossing.

The SV-40 comment at `gloss.ts` — "nothing to preload… the first labels no longer wait
on a whole-history projection" — is what this bug disproved. The wait did not
disappear; it moved to every line. That comment gets rewritten to say what is true.

#### Explicit non-goal

The warm response must not be read back into `_known` or any decision path. SV-40
moved the decision server-side precisely because the client keys by surface while the
data keys by lemma; reviving a client-side known-set would reintroduce the
surface-vs-lemma bug that made the original defect invisible. This call exists only
for its server-side side effect.

## Testing

Blackbox where possible, per the repo's testing rule.

- **B:** against a cold cache, issue a gloss request and abandon it early, then assert
  a subsequent request is fast and that `deck_cache.full_folds()` did not increment a
  second time. A discarded fold shows up as a second full fold; the existing
  `builds()` / `full_folds()` counters are the seam.
- **B:** a panic inside the fold surfaces as an error response, not a wedged slot.
- **C1:** `POST /v2/words/{lang}/warm` returns `cached: false` on a cold slot and
  `cached: true` on the immediately following call.
- **C2:** `start()` with a faked `browser.runtime.sendMessage` sends the warm message
  exactly once per bind; a rejecting or timing-out warm call leaves `_glossable` true.
- **C2 regression guard:** `_known` remains empty after `start()`.

## Version and docs

- Patch bump `0.44.10 → 0.44.11` via `pnpm version:set`, plus the manual
  `extension/wxt.config.ts` bump in the fork (the fan-out script cannot reach it).
- New endpoint doc `docs/cloud-api/post-words-lang-warm.md`, following the existing
  one-file-per-endpoint convention.
- A short cold-start note added to `docs/cloud-api/post-gloss.md`, since that is the
  behaviour being fixed.

## Out of scope

- **The ~20 s cold fold itself.** Making the restore cheaper is real work with real
  value — Cloud Run scales to zero, so production users hit the same cold window after
  idle — but it is a separate piece of work and does not block this fix.
- **Raising either timeout cap.** B makes it unnecessary; see the rejection above.
- **Parallelising `translate_survivors`.** Only one or two words survive per line in
  practice, so the sequential loop is not the bottleneck.
