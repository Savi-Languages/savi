# Decision: the extension owns its sign-in; the daemon splits its credentials

**Date:** 2026-08-13 · **Decided by:** Khalifa (with a Codex consult and Claude analysis, 2026-08-12) · **Status:** adopted, pending Leon's read
**Supersedes:** the shared sign-in design in savi#22 + asbplayer#20 (both close unmerged)

## What happened

On 2026-08-08, every AI feature in the extension went silently dead for 17 hours, with the UI blaming the LLM provider. The chain: under the shared sign-in design, the extension has no session of its own — the desktop app publishes its access token to `session.json`. The app was quit; the published token expired within the hour; the extension fell back to the LAN token; the daemon left `OwnerJwt` empty; `enrichment.rs` returned `None` with no log line. Diagnosing it took a log read, an auth-middleware read, and checking the published `expiresAt` against the clock.

The consult's sharpest line stands as the diagnosis: **the 17-hour outage is expected behavior, not an edge case** — a long-lived browser feature was leasing its identity from a process the user can terminate.

## The root fault

Two, actually:

1. **Identity ownership.** The extension is a first-class cloud client — it calls `/v2/gloss`, `/v2/words/*`, `/v2/ai/translate`, `/v2/settings` directly, so a daemon relay can never cover it. A first-class client borrowing a dying credential from another process will always fail this way. (Also load-bearing: the extension may eventually ship to users who never install the desktop app — confirmed as a real trajectory 2026-08-13. Identity architecture shouldn't be optimized around today's packaging.)
2. **One bearer, two meanings.** The daemon's auth middleware accepts a single `Authorization` bearer that means either "may this caller talk to this daemon" (LAN token) or "which cloud account owns this request" (owner JWT). Overloading them means a wrong-account JWT isn't a degraded state — it's a total 401 on every local endpoint: tokenizer, dictionary, capture, mining, all dead over a credential only AI needs.

## The decision, in three parts

### 1. Credential split — lands first

Separate the two questions the bearer currently conflates:

- The extension keeps sending the **LAN token** as the daemon `Authorization` bearer. Local capability never depends on cloud identity.
- The extension sends its **account JWT in a separate header** (`X-Savi-Account`).
- The daemon sources `OwnerJwt` from that header, verified against the pinned owner as today.
- A mismatched account yields an **empty `OwnerJwt` and a typed `accountMismatch`** reason — AI features off with an honest message; every local endpoint keeps working. asbplayer#22 already carries the typed-reason plumbing (`noAccount` / `disabled` / `noDaemon` / `provider`); this adds one variant beside them.

This goes first because it is correct under *either* sign-in model, and because without it, extension-owned sign-in converts a careless wrong-account sign-in into a failure worse than the outage it fixes.

### 2. Extension-owned sign-in

The extension keeps its own Supabase session and refresh-token lineage; the desktop app keeps its own. GoTrue rotates the two lineages independently, so neither invalidates the other — the refresh-race objection only applied when two clients shared one lineage. Access-token publishing, the native-messaging host, and `session.json` all come out; the desktop app **deletes any existing `session.json` on upgrade** (it's a live token on disk). Cost accepted: two sign-ins per machine (once per browser profile, once in the app).

### 3. What we're explicitly not building

Full pairing — dual identity display, account reconciliation flows. The consult recommended "explicit pairing plus account-consistency enforcement before shipping"; for two builders dogfooding, the typed `accountMismatch` *is* the consistency enforcement, and the rest is productization-time work. Revisit alongside the other items in the design doc's Productization Considerations.

## What this means for the open PRs

| PR | Disposition |
|---|---|
| savi#22, asbplayer#20 (one sign-in, both halves) | Close unmerged. The published-session design is superseded; the native-messaging host goes with it. |
| asbplayer#26 (credential-transition re-arm) | **Keep the mechanism — rebase onto `main`.** It's currently based on #20's branch. The watcher survives the architecture change: as its own body says, the `alarms` heartbeat and a revoked refresh token move the session "without a ceremony either." The `?? nativeAccessToken()` fallback lines in `account.ts` conflict and come out; the PR body's framing changes from "the app publishes with no extension-side event" to the offline-expiry / alarm-refresh cases. |
| asbplayer#22 (honest AI-empty reasons) | Unchanged and load-bearing — `accountMismatch` slots in beside `noAccount`. Its sign-in copy should lead with the extension's own sign-in once part 2 lands. |
| savi#23 + asbplayer#23, asbplayer#21, savi#19/#20/#21 | Independent of this decision; merge ahead of it. |
| sv-33 / sv-35 stacks (savi#24/#25, asbplayer#24/#25) | Unaffected in content; rebase after the small PRs land. They're stacked — merging #25 merges #24. |

## Sequencing

1. Merge the independent small PRs (savi#19/#20/#21/#23, asbplayer#19/#21/#22/#23) so the field is clear.
2. Land the credential split (daemon middleware + extension header + `accountMismatch` variant).
3. Land extension-owned sign-in; close savi#22 + asbplayer#20; ship the `session.json` cleanup.
4. Rebase asbplayer#26 onto `main`; then the sv-33/sv-35 stacks.
