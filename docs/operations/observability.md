# Observability — logs and product analytics

> New here? See the [concepts primer](../README.md).

Two separate pipes with different jobs, different audiences, and different
privacy rules. Keep them separate.

| | Server logs | Desktop logs | Product analytics |
| --- | --- | --- | --- |
| Where | Cloud Logging (GCP) | the daemon's stderr | PostHog |
| Written by | `savi-cloud` | `savi-daemon` | the clients (`packages/ui` → each host) |
| Shape | free text + severity | free text | named events + numeric/enum properties |
| May contain | lemmas, ids, timings | episode titles, paths | **codes and numbers only** |
| Who can read it | us | whoever launched the binary from a terminal | us |

**Desktop logs are not collected anywhere.** `savi-daemon` writes ~66 plain
`eprintln!`s; in the shipped app they go to a stderr nobody is attached to,
because the app is double-clicked. They are a live-debugging aid, not
telemetry, and they may name episodes — so they are the one pipe that must
never be forwarded wholesale. What the desktop reports instead is described
under [Capture events](#capture-events).

The daemon has no severity levels — the cloud's `SAVI_LOG` floor does not
apply to it. The one control is **`SAVI_VERBOSE`** (any value but
`0`/`false`/empty), which adds the per-segment capture lines; the
once-per-capture ones (armed, stored) are always on:

```sh
SAVI_VERBOSE=1 /Applications/Savi.app/Contents/MacOS/savi
```

> Two conventions for one job, and worth reconciling: `savi-cloud` takes
> `SAVI_LOG=debug|info|notice|warning|error`, the daemon takes a boolean
> `SAVI_VERBOSE`. Giving the daemon a real level floor means migrating ~66
> unconditional `eprintln!`s, which is why it has not happened yet — not
> because the split is intended.

## Server logs

`savi-cloud` emits **one JSON object per line on stdout**, which Cloud Run
ships to Cloud Logging with no agent. The `severity` field is the load-bearing
part: a plain-text line arrives as `DEFAULT`, which cannot be filtered, alerted
on, routed, or excluded — so everything below depends on it.

Call sites use the macros in [`crates/savi-cloud/src/logging.rs`](../../crates/savi-cloud/src/logging.rs):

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

Split by severity, applied by [`scripts/operations/setup-cloud-logging.sh`](../../scripts/operations/setup-cloud-logging.sh)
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
`transport | no_index | decode | stale_index | timeout | http_error | other` — never the
message, which can carry an episode id or a URL. That distinction is not
theoretical: `transport` vs `no_index` is precisely what took four rounds to
work out by hand when local episodes silently fell back to speech.

**What the SDK adds on its own.** posthog-js also autocaptures clicks, and by
default it records the clicked element's text and attributes. A study word in
the player is a `<button>`, so a tap would send the word. Both hosts spread
`POSTHOG_PRIVACY_CONFIG` ([analyticsPrivacy.ts](../../packages/ui/src/lib/analyticsPrivacy.ts))
into `posthog.init`. It masks text and attributes, redacts URLs in
`before_send`, and pins session recording, flags, heatmaps and console
capture off in code. Two layers of tests cover it:

- `analyticsPrivacy.test.ts` (vitest) checks the config's values and that
  both hosts spread it into `posthog.init`.
- [apps/web/qa/app/analytics.spec.ts](../../apps/web/qa/app/analytics.spec.ts)
  (Playwright, `pnpm --filter @savi/web test:mobile analytics`) runs the real
  SDK against the real `PlayerView`. The protected fixture uses web startup
  with a synthetic account and local, unbatched, uncompressed transport.
  It checks disabled startup, explicit events and identity reset. It also
  taps an annotated word and checks
  mocked analytics URLs and bodies through network idle after the tap.
  Unexpected external requests fail the test. For local isolation,
  the spec answers PostHog itself. A control run without the config must
  show the word leaking, so the protected run can't pass just because
  autocapture never fired.

Web deployment injects both variables only for the live main channel.
Previews omit analytics. Web exception capture is disabled because error
messages can contain arbitrary study text.

### Every event carries which build it came from

`apps/desktop/src/posthog.ts` registers three super properties at init, so they
ride on everything — `capture_*`, `$exception`, the lot:

| | |
|---|---|
| `app_version` | the release, from `package.json` at build time |
| `app_platform` | `win32` / `darwin` |
| `app_arch` | `arm64` / `x64` |

Without these an event says *what* happened and nothing about *where*, and the
first question asked of any spike has no answer: which release, and which
platform? A run of Windows-only capture failures was invisible here for exactly
that reason — `all_segments_lost` fired and nothing separated a broken build
from one odd machine.

`app_arch` earns its place separately from `app_platform`. PostHog's autocapture
reads the user agent, which tells Windows from macOS and says nothing whatever
about arm64 versus x64 — and the costliest bugs in this codebase so far were
specific to Windows on Arm, a population the UA cannot even name.

The values are build-time constants injected by `vite.config.ts`, taken from the
BUILD host. That is exact rather than approximate: tauri cannot cross-compile,
so the machine that built the bundle is the machine it runs on
(`scripts/build-desktop.mjs` enforces it). The webview's own alternatives are
worse — a UA string that omits architecture, or an async Chromium-only
client-hints call WKWebView does not implement.

`apps/web` registers `app_version` the same way and stops there: platform and
browser are the user agent's to report and PostHog autocaptures them. The
architecture of a desktop bundle is the part no user agent can see, which is why
only that host names it.

### A run that ends badly reports itself on the next start

A process that dies cannot file its own report. When the daemon took the whole
app down with `STATUS_STACK_BUFFER_OVERRUN` — freeing a stack pointer the first
time it tapped a process — PostHog recorded *silence*: no event, no
`$exception`, nothing, while capture simply never worked. Analytics said the
app was fine because the app was gone.

So the shell writes a marker file at startup and removes it on `RunEvent::Exit`.
A marker still present at the next start means the previous run never got there,
and the webview reports it once:

```ts
{ event: "previous_run_unclean_exit", properties: { previous_version: "0.51.9" } }
```

`previous_version` is the point — the difference between "a crash happened" and
"0.51.9 crashes". A force-quit trips this too, which is why the event says *did
not exit cleanly* rather than *crashed*; neither should be common, and both are
worth knowing about.

### Capture events

Capture is the one path that runs while nobody is looking at the app, so it is
the path whose failures used to be invisible. The daemon raises three kinds of
thing, and they are NOT the same pipe:

| Daemon type | Goes to | Shown as |
| --- | --- | --- |
| `CaptureFault` | dialog + analytics | native error dialog; `capture_fault` |
| `CaptureWarning` | console + analytics | `console.error`; `capture_warning` |
| `CaptureEvent` | analytics only | nothing user-facing; the event itself |

`CaptureEvent` is routine lifecycle fact — nothing is wrong, so nothing is
printed in the webview and no dialog appears. Each is relayed by the desktop
shell as a Tauri event (`savi://capture-event`) and handed to PostHog by
`apps/desktop/src/App.tsx`:

| Event | Properties | Answers |
| --- | --- | --- |
| `capture_armed` | `sourceApp` | did the tap attach, and to which app |
| `capture_audio_unavailable` | `reason` | why it could not |
| `capture_stored` | `segments`, `lines`, `keptMs`, `coveredMs` | did an episode reach the library, and how much of the watch survived |
| `capture_stored_subtitles_only` | `lines`, `audioRequested`, `audioLost` | **how often a watched episode produces no take** |
| `capture_fault` | `reason` | the failures that cost recording |

`audioRequested` is the load-bearing one: `false` is a subtitles-only session
working as intended, `true` is an episode that recorded nothing it was told to.
Collapsing them into one number is how that failure stayed uncounted.

Every `reason` is a CODE, never the underlying message: `capture_error_code`
buckets the tap's failure text (which names devices, OS versions and Core Audio
internals) into `unsupported_os | no_output_device | timeout | core_audio |
audio_engine | other`, and `CaptureFault` carries its own `code` beside the
prose title and detail. `other` growing is the signal to add a bucket.

The stderr line for each of these moments deliberately DOES name the episode.
That is the point of keeping them separate payloads: forwarding the log line
verbatim is the obvious implementation and the leaking one, so
`analytics_events_never_carry_what_the_learner_is_watching` asserts it in the
daemon suite rather than leaving it to review.

**Faults are relayed from the sink wrapper, not from `report_fault`** — faults
have two emitters (`report_fault` and the audio engine's own `announce`, which
never sees `AppState`), and the wrapper is where both converge. The event
therefore fires exactly when the user is told, and inherits the same rate limit:
a full disk fails every write, so the unlimited version would be tens of events
a second.

This works identically on Windows and macOS because it is all webview: closing
the window *hides* it rather than destroying it, so the relay is alive while
Savi sits in the tray — which is when captures actually happen.

Users are identified by **account id only**. Email is deliberately not sent —
the id already correlates a person's sessions, and the address is what turns
pseudonymous analytics into personal data held by a third party.

### When it is on

| Build | Sends? |
| --- | --- |
| production (`import.meta.env.PROD`) | yes |
| `pnpm dev:local:* --db` | yes — the script sets `VITE_POSTHOG_ENABLE_IN_DEV=1` |
| `pnpm dev:remote:* --db` | yes — same script, same flag |
| `pnpm dev:prod:*` | **no** |
| `pnpm dev:local:*` without `--db`, any other dev run | **no** |
| no `VITE_POSTHOG_KEY`/`HOST` | no — a silent no-op, never an error |

Dev is silent because a debugging session can fire hundreds of events into the
same funnels the real ones live in.

Reporting follows `--db`, not the backend's address. `--db` is the run that
touches the REAL Supabase data, so its events describe real study sessions and
are worth keeping; every other local run uses a throwaway in-memory store.

`dev:prod:*` deliberately does NOT report, even though it talks to the
deployed cloud. It is the casual "does this work against prod" run, and its
events would be indistinguishable from genuine production usage — which is
exactly the data they would corrupt.

Missing credentials must never break a build — a contributor without keys has
to be able to run the app.

### Checking that it works

Every build says which mode it is in, on startup:

```
savi: analytics ON -> https://us.i.posthog.com
savi: analytics off (dev build) — use `pnpm dev:local:* --db`, or prefix VITE_POSTHOG_ENABLE_IN_DEV=1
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
same mechanism `dev:prod:*` uses for `VITE_SAVI_API_URL`.)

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
