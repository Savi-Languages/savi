# Observability — logs and product analytics

> New here? See the [concepts primer](./README.md).

Two separate pipes with different jobs, different audiences, and different
privacy rules. Keep them separate.

| | Server logs | Product analytics |
| --- | --- | --- |
| Where | Cloud Logging (GCP) | PostHog |
| Written by | `savi-cloud` | the clients (`packages/ui` → each host) |
| Shape | free text + severity | named events + numeric/enum properties |
| May contain | lemmas, ids, timings | **codes and numbers only** |

## Server logs

`savi-cloud` emits **one JSON object per line on stdout**, which Cloud Run
ships to Cloud Logging with no agent. The `severity` field is the load-bearing
part: a plain-text line arrives as `DEFAULT`, which cannot be filtered, alerted
on, routed, or excluded — so everything below depends on it.

Call sites use the macros in [`crates/savi-cloud/src/logging.rs`](../crates/savi-cloud/src/logging.rs):

```rust
savi_notice!("savi: projections {lang} — FULL FOLD of {rows} events ({:?})", elapsed);
savi_warn!("lemma_state save failed for {lang} (cache only, read still served): {e}");
```

| Severity | Means | Examples |
| --- | --- | --- |
| `DEBUG` | loop-level detail | (none yet; off everywhere by default) |
| `INFO` | routine, per-request | projection delta timings, `words/list` served-in |
| `NOTICE` | notable, not wrong | **full fold**, server start, provider configured |
| `WARNING` | failed, request survived | `lemma_state` save failed, JWKS refresh failed |
| `ERROR` | failed, caller can tell | — |

`NOTICE` is the answer to "did something expensive happen?" without reading
every request. A full fold is the case it exists for: never an error, always
worth knowing about, and a sudden run of them means the projection cache is
being invalidated more than it should be.

### Levels and output shape

`SAVI_LOG` sets the floor (`debug|info|notice|warning|error`). Defaults differ
by context, because the audiences do:

| Where | Default | Format |
| --- | --- | --- |
| Cloud Run (`K_SERVICE` set) | `INFO` | JSON, one object per line |
| Anywhere else | `WARNING` | `[warning] message` |

A dev terminal wants what broke, not a line per request competing with Vite's
output. `pnpm dev:local:*` therefore runs the cloud at `WARNING`; pass
`--log info` (or any level) through the dev script to get the detail back:

```sh
pnpm dev:local:desktop --log info
pnpm dev:local:web --db --log debug
```

### Retention

Split by severity, applied by [`scripts/setup-cloud-logging.sh`](../scripts/setup-cloud-logging.sh)
(idempotent — re-run it any time):

| Severity | Bucket | Retention |
| --- | --- | --- |
| `>= WARNING` | `savi-warnings` | **60 days** |
| `< WARNING` | `_Default` | **30 days** |

Retention in Cloud Logging is a property of a *bucket*, not a severity, so
"keep warnings longer" is really "route warnings elsewhere". The script also
adds an **exclusion** for `severity>=WARNING` on the `_Default` sink — without
it, every warning is stored (and billed) in both buckets, because an entry
matches every sink it qualifies for. Sink filter and exclusion filter must stay
identical; if they drift, warnings are stored twice or not at all.

Cost is not currently a concern — Cloud Logging's free ingestion allowance is
far above what two users generate. The severity split exists to make the logs
*usable*, and to give a lever if that ever changes: an exclusion filter drops
matched entries before ingestion, so they are never billed.

## Product analytics

`packages/ui` is a pure library and must not know PostHog exists. Views call
the seam:

```ts
trackAnalyticsEvent({ event: "flashcard_session_started", properties: { card_count: 20 } });
```

Each host binds the vendor (`apps/web/src/posthog.ts`, `apps/desktop/src/posthog.ts`)
and subscribes. Swapping vendors touches two files; no view imports an SDK.

### What may be sent

**Codes and numbers.** Never transcript text, episode titles, lemmas, or
anything describing *what* the learner is studying — that is sensitivity-tiered
(hard constraint #2) and this pipe leaves the device for a third party.

The clip diagnostics are the worked example. The console keeps the detail
(episode id, bounds, split timings); the event carries a classified reason:

```ts
{ event: "clip_playback_failed",
  properties: { reason: "transport", source: "daemon", index_ms: 7 } }
```

`reason` comes from `clipFailureReason`, which maps an error to one of
`transport | no_index | decode | timeout | http_error | other` — never the
message, which can carry an episode id or a URL. That distinction is not
theoretical: `transport` vs `no_index` is precisely what took four rounds to
work out by hand when local episodes silently fell back to speech.

Users are identified by **account id only**. Email is deliberately not sent —
the id already correlates a person's sessions, and the address is what turns
pseudonymous analytics into personal data held by a third party.

### When it is on

| Build | Sends? |
| --- | --- |
| production (`import.meta.env.PROD`) | yes |
| `pnpm dev:local:* --db` | yes — the script sets `VITE_POSTHOG_ENABLE_IN_DEV=1` |
| `pnpm dev:remote:*` | **no** |
| `pnpm dev:local:*` without `--db`, any other dev run | **no** |
| no `VITE_POSTHOG_KEY`/`HOST` | no — a silent no-op, never an error |

Dev is silent because a debugging session can fire hundreds of events into the
same funnels the real ones live in.

Reporting follows `--db`, not the backend's address. `--db` is the run that
touches the REAL Supabase data, so its events describe real study sessions and
are worth keeping; every other local run uses a throwaway in-memory store.

`dev:remote:*` deliberately does NOT report, even though it talks to the
deployed cloud. It is the casual "does this work against prod" run, and its
events would be indistinguishable from genuine production usage — which is
exactly the data they would corrupt.

Missing credentials must never break a build — a contributor without keys has
to be able to run the app.

### Checking that it works

Every build says which mode it is in, on startup:

```
savi: analytics ON -> https://us.i.posthog.com
savi: analytics off (dev build) — use `pnpm dev:remote:*`, or prefix VITE_POSTHOG_ENABLE_IN_DEV=1
savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)
```

**In the desktop app that line is in the WEBVIEW's console** — right-click →
Inspect Element. It never reaches the `tauri dev` terminal, and neither does
any other `console.*` the app writes. Looking in the terminal and seeing
nothing is the expected result, not a broken build.

To see events actually arrive, run the path that is meant to report and watch
PostHog's **Activity** view, which is live:

```sh
pnpm dev:local:desktop --db     # real database, reports
```

Start a review session → `flashcard_session_started` should appear within a few
seconds. Press `o` on a Drive-hosted line to provoke `clip_playback_slow`.

Any run can be opted in for one invocation:

```sh
VITE_POSTHOG_ENABLE_IN_DEV=1 pnpm dev:local:desktop
```

(Vite exposes any `VITE_`-prefixed variable from the process environment — the
same mechanism `dev:remote:*` uses for `VITE_SAVI_API_URL`.)

To confirm the GATE works rather than the pipe — that an ordinary dev run is
silent — run plain `pnpm dev:local:desktop` and filter the inspector's Network
tab for `posthog`: there should be no requests at all.

### TEMPORARY: everyone is marked internal (remove at launch)

Both hosts call `posthog.setInternalOrTestUser()` right after `identify`, which
tags the person into PostHog's built-in **Internal/Test Users** cohort. The
project's *"filter out internal and test users"* setting then keeps them out of
insights and dashboards.

This is correct **only before publication**, when the entire user base is the
builders and whoever they hand a build to, so every session genuinely is a test
session. Doing it in code rather than by listing account ids in the PostHog UI
means a new tester is covered the moment they sign in.

> **Remove this at launch — [SV-42](https://linear.app/tianxiao-cao/issue/SV-42).**
> Left in, every real user is tagged internal and
> every insight reads zero — a failure that looks like "nobody uses the app"
> rather than like a bug, which is the kind that survives a long time. It lives
> in `markInternalPreRelease()` in each host's `posthog.ts`, deliberately as a
> named function in one place per host rather than an inline call, so deleting
> it is a two-file change with a grep-able name.

Events, session replays and `$exception` reports are unaffected — the filter
only touches insights, which is what makes this safe to run during dogfooding.

### Credentials

`VITE_POSTHOG_KEY` is the **Project API key** (`phc_…`) from PostHog's
Settings → Project. It is write-only ingest and ships in the client bundle by
design, like the Supabase anon key. It is *not* the Personal API key, which can
read your data and must never be in a build.

`VITE_POSTHOG_HOST` is the ingestion host shown beside the key —
`https://us.i.posthog.com`, `https://eu.i.posthog.com`, or your own domain when
self-hosting. Region matters: a key from the EU cloud will not ingest against
the US host.

Both live in `apps/.env` (see [`apps/.env.example`](../../apps/.env.example)),
shared by both hosts.

## Not done: cloud → PostHog

Cloud Logging cannot push to PostHog directly; it would take a Pub/Sub sink and
a function translating entries into `capture` calls — real infrastructure to
maintain, and it would put server *logs* into a *product analytics* tool, where
they aggregate badly and carry fields that do not belong there.

If server-side events are ever wanted, the cheap path is for `savi-cloud` to
call PostHog's capture API directly for the handful that matter, with the same
codes-and-numbers rule. Logs stay in Cloud Logging, which is built for them.
