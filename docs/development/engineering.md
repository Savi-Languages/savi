# Engineering decisions and verification

## Running checks

Install dependencies with `pnpm install --frozen-lockfile`. The root prepare
script installs a pre-commit check when no hook already exists. Existing
custom hooks stay intact. To integrate a custom hook, run
`node scripts/verify.mjs --staged` from it. Checks in CI run independently.
Use the [workspace manager](../workspaces.md) before editing.

| Command | Coverage |
| --- | --- |
| `pnpm verify --staged` | Staged file sizes and widths, whitespace, reference changes and new error handling |
| `pnpm review:structure` | Size, function length and nesting in the diff from the local main merge base |
| `pnpm lint:length` | [500 code lines per file](#file-size), exceptions and untracked source outside Git's ignore rules |
| `pnpm lint:architecture` | Platform boundaries, static import cycles and [shared widget ownership](#widget-ownership) |
| `pnpm verify` | Changes since the local main merge base, uncommitted files, shared checks and relevant test suites |
| `pnpm verify --native` | Wire compatibility, offline outbox, duplicate events and disclosure |
| `pnpm test` | Full [test suite](../../scripts/README.md) |
| `pnpm test:visual` | Coast references and appearance on configured browsers |

Check [CI and release](ci-cd.md), [mobile QA](../testing/mobile-review-qa.md)
and [repair](repair.md) when preparing changes. Run focused tests first.
Automated checks identify known mistakes. Inspect each changed behavior,
including unsupported clients and differences between native webviews.
Use private synthetic fixtures. Never upload personal recordings, credentials,
migration data, user databases or private diagnostics.

## Architecture and compatibility

The shared UI is a source library. Run it through a host. Use the existing
Coast controls, including the shared choice control for mutually exclusive
options. Keep dynamic measurements in markup and visual styles in shared CSS.
Verify the [current migration](coast-migration.md) and reviewed references
before starting a new implementation. Test WebKitGTK, WKWebView and WebView2
compatibility when selecting browser APIs. Keep the desktop app in the Dock
and app switcher. Preserve the tray, local sidecars and operating system
permission flows. Use the platform adapters for capture and local processes.

Use `pnpm dev:local:web` or `pnpm dev:local:desktop` for local development.
Web uses the service worker by default. Use `--no-sw` to test the fallback.
A local cloud still verifies real logins. Local `--db`, remote development
and production commands can write live data. Keep these out of routine tests.
Build the desktop bundle on its target OS. The root version is shared across
the workspace, including the packaged extension. Use `pnpm version:set X.Y.Z`
and review whether the change is a feature or a patch.

Keep savi-core lean and independent of host SDKs. Share study presentation
through savi-study. The Rust axum cloud owns aggregate projections, AI calls
and scene prompts. Keep provider-specific work behind the server interface
and Postgres portable. Keep the daemon free of cloud credentials. The client
provisions trust and drains the SQLite outbox. LAN query tokens remain
LAN-only. Keep API keys out of distributed builds. Preserve existing
transcript processing and account deletion guarantees. Changes to encryption,
cloud providers, sync platforms, UI frameworks or capture scope need explicit
founder review.

Keep Rust and TypeScript wire contracts compatible with older clients.
Document each changed route or table in its own reference in the same commit.
The checks recognize literal Axum route registrations and common SQL table
statements. Review payload semantics, generated routes, data migrations,
indexes and handler-only changes separately. Check [cloud](../cloud-api/README.md),
[daemon](../daemon-api/README.md) and [database](../database/README.md)
references and their indexes.

### Responsibilities and readability

Give each file one reason to change. Describe it in one sentence in review.
Keep small helpers beside their only caller when they maintain the same
invariant. If a change in storage, navigation or rendering would involve
unrelated decisions in that file, separate those decisions behind a small
typed interface. Follow the [feature split](#how-to-split-a-feature) below.

Use these prompts in review. Both need judgment. A counter cannot establish
whether the code is cohesive, has a single state owner or is easy to test.

- **Aim for fewer than 40 lines per function.** At 40 physical body lines,
  including whitespace and comments, check for a distinct operation with a
  useful name, inputs and output. A cohesive JSX tree, data mapping or
  linear sequence can stay together. At **100 or more body lines**, explain
  in review why each retained function belongs together and how it is tested.
- **Aim for at most three nested control-flow levels.** Count decisions,
  loops, exception handling and switch or match blocks within one function.
  Count an else-if chain once. JSX tags do not add levels. Start over for
  each callback and also review how the callbacks interact. At a fourth
  level, try an early return, a named predicate or a separate decision
  function. Start with code that crosses both thresholds.

`pnpm review:structure`, the staged check and verification report new or
growing findings in JS and TS, including JSX, TSX and callbacks. Counts
include the body delimiters. The scanner counts `if`, loops, `switch` and
`try`. Ternaries and JSX do not add levels. It pairs repeated function names
in declaration order, so renames and reordering can affect the comparison.
Review other languages, nested callbacks and complex expressions manually.
These prompts do not fail the build. Record decisions in the PR notes.

Keep dependencies pointing toward the code that makes decisions. Pass a
small interface for storage or platform effects. Avoid importing an index
that re-exports the current module. The architecture check flags new
cycles between JS and TS files using local static imports, re-exports and
literal `require` calls. It understands current workspace string exports
and app aliases. Check dynamic loading, native code and new aliases by
hand. Remove existing extension pairs from the baseline as cycles disappear.
Do not expand the baseline to make a change pass.

### Widget ownership

Before adding a widget, search for its role, accessible label and CSS hooks
in the host and shared library. Use one implementation for the same behavior
within a design system. Pass data, callbacks and children to it. Put
platform-specific behavior in the host. Check each caller's keyboard,
focus, disabled state, layout and labels. Explain distinct behavior when
two controls look similar.

- Use `KanjiCard` for the character and `KanjiSection` for the heading and
  grid. `KanjiBreakdown` adds the list and optional credits. Books and
  episodes compose `ReadListenPage` and its controls.
- In shared views use `PreferenceSwitch` for a labelled checkbox or switch,
  `SwitchButton` for a button that toggles with Enter, and `ChoiceGroup`
  for mutually exclusive choices. Keep selection chips and native fields
  with form submission or validation requirements distinct.
- Extension settings use their own MUI controls in `ui/components`.
  Reuse `SettingsSwitch`, `SettingsNumberField` and `SubtitleTrackSelector`.

The [ownership check](../../scripts/checks/widget-ownership.mjs) protects
registered declarations, distinctive class names and shared view controls.
Update the registry and its tests when moving an owner. Review other cases
by behavior, since renamed components with different markup can still
duplicate an existing widget.

### File size

Keep each source file at **500 code lines or fewer** by default. A nonblank line
with code counts once, even if it also contains a comment. Blank lines
and comment-only lines are free. Preserve useful explanations, readable
formatting and the existing formatter for each workspace.

| Code lines | Action |
| --- | --- |
| Below 300 | Keep related code together. There is no target length. |
| 300–399 | Check for a new responsibility before adding more behavior. |
| 400–500 | Review module boundaries, state ownership and testability. |
| Above 500 | Split along a real boundary or request independent review. |

Do not compress code, cut at arbitrary line numbers, add forwarding
wrappers or pass props through unrelated layers just to satisfy a count.
Apply the same rules to human and AI contributions.

Use `pnpm lint:length` while editing. The commit hook checks the staged
content, including partially staged files. Verification checks each
commit, including merge resolutions, and the combined diff. CI also runs
the full source check in
`pnpm test:scripts`. A failure gives the file, count and a suggestion.

The [language list](../../scripts/checks/code-lines.mjs) covers app and
extension code, native code, tests, styles, migrations, scripts and
workflows. Add a grammar and a test when introducing another language.
Documentation, data, lockfiles, generated outputs and third-party bundles
are outside the limit.

#### Reviewed exceptions

Keep an oversized unit together only when splitting would obscure a
single invariant. Eligible cases are an exhaustive state machine
(`state-machine`), a test fixture (`fixture`), declarative configuration
(`declarative`) or tightly related type definitions (`types`). Explain
why the natural split would make the behavior harder to verify. A deadline
or an entire page with unrelated responsibilities does not qualify.

1. Run `pnpm lint:length`. Use the exact repository-relative path, reported
   count and SHA-256 fingerprint. Do not paste a raw file hash on Windows.
2. In [the requests list](../../.github/size-exceptions.json), add an
   object with exactly six fields. Use `path`, integer `lines`, `sha256`,
   `category`, `reason` and `verification`. The last two are substantive
   explanations of the boundary and actual tests run. Stage source and
   request together. Keep the list as `[]` when empty.
3. Run `pnpm verify`. Local checks validate the request only. Ask an
   independent writer to check the code, rationale and regression coverage
   and [approve each requested file](ci-cd.md#pr-checks) on the PR.
   Never put approval claims in the manifest.
4. Renew a request on any edit, including a comment, even at the same line
   count. CRLF and LF are equivalent. Remove entries for deleted files and
   those back within 500 lines. Move or remove the old entry on rename.
   Stale, duplicate, wildcard and unused requests fail checks.

Keep only one new oversized source revision per path in the branch history.
An intermediate commit cannot use a temporary request and drop it before
review. Keep the file within the limit until its final revision is ready.
If protected main has since changed the request, refresh the branch first.

#### How to split a feature

1. **Find the part that changes independently.** Trace callers and start
   with a test for the public behavior. Keep the existing route, import
   or trait as the entry point. Name each new file for what it owns.
2. **Separate decisions from effects.** Move calculations, validation
   and transformations into pure functions. Give the platform adapter
   ownership of I/O, errors, cancellation and cleanup. Pass only the
   capabilities the caller needs across this boundary.
3. **Keep a single owner for mutable state.** A page or session hook
   owns the clock, queue and subscriptions. A control receives the
   current values and callbacks. Reuse the shared control at its call
   sites. Check that a second view cannot start a second timer, fetch
   or subscription.
4. **Group by feature first.** Keep helpers and behavior tests beside
   the feature that uses them. Move a component to a shared folder when
   multiple callers use the same behavior. Keep imports directed from
   the entry point toward smaller modules to avoid cycles.
5. **Verify the boundary.** Test pure decisions with small examples,
   adapters with isolated fixtures and one complete path through the
   entry point. Compare request counts and resource cleanup when
   moving a cache, listener or expensive operation.

For example, subtitle glossing keeps the controller in `gloss.ts`.
Under `gloss/`, `segments.ts` splits text, `decisions.ts` chooses which
words get labels, `client.ts` handles requests and caching, and
`markup.ts` renders the result. A change in presentation can be tested
without starting a second translation client.

### Finding a UI change

Start at the route in `packages/ui/src/views`. The screen owns the session.
Feature folders hold the controls, hooks and pure functions it composes.
Look for an existing shared control before adding a feature-specific one.

- Episodes and books both use `ReadListenPage`. For a layout problem, check
  the shared shell and `ReaderTransport` first. For a book, follow
  `ReaderView` to `reader/ReaderSession`, then the hook for audio, progress,
  translation or viewport state. Keep one playback controller per session.
- `PlayerView` owns the episode audio element, recovery and queue handoff.
  For an incorrect time, compare `player/usePlaybackClock` with the saved
  checkpoint in `lib/playback`. For lock-screen actions, start with
  `player/episodeMediaSession` and `player/useNativeQueue`. Run
  `pnpm --filter @savi/ui exec vitest run src/views/player` for these cases.
- For a dictionary issue, trace `WordStudyDialog` into `wordStudy`. Lookups,
  translation, the selected passage and export controls have separate owners.
  Review uses `review/CardStage` and the same study controls.
- The public library entry points stay in `packages/ui/src/lib`. Wire types
  live in `contracts`. Reading storage and document operations live in
  `reading`, offline mutations in `queue` and route parsing in `navigation`.
  Keep internal imports pointed at the module that defines the symbol.
- The extension keeps its own platform controls. Under `apps/extension/src`,
  see `player/components/controls`, `ui/components/dictionary-settings` and
  `ui/components/statistics`. Shared settings types live in
  `lib/settings/model`.

For styles, start at the existing stylesheet import. Follow its ordered
imports to the rules for that feature. Check both the cascade and the
shared Coast tokens before changing a selector.

## Consent and event integrity

Keep ambient audio on the device. Transcribe locally. Aggregate short windows
into session and source events before upload. Capture writes first to SQLite
and must continue offline. Preserve immutable client UUIDs and retry-safe
push-only ingestion. Corrections append events. Derive knowledge, SRS,
streaks and other projections from the log. Mutable profile settings have
their own update semantics.

Keep ambient capture separate from explicitly initiated playback capture.
The extension handles attended subtitled playback. Never enable ambient
browser or mobile capture. Android MediaProjection and iOS ReplayKit require
system consent. Respect protected content, exclude the app's own Android
playback, bound private storage and require review before transcript import.
Keep personal-only capture out of product builds. Deliberately saved library
audio is local first with optional sync disabled by default. Transcripts have
a separate preference. Preserve the disclosure for stored practice sessions.
Review [the immersion loop](../learning/immersion-loop-design.md) and
[observability](../operations/observability.md) for the relevant data flows.

## Diagnostics

Use the existing fault model and shared summaries. Normalize unexpected
failures with `toSaviError`. Preserve the underlying cause and distinguish
the activity from the reason it failed. Keep actionable summaries stable
across screens. Display the deepest cause and make local diagnostics
available on demand. Report once at creation, including retried failures.
Use expected faults only for intentional control flow. Record a reason
for exceptions. Keep server logs structured and separate from analytics.
Send only approved codes, fixed summaries and numeric or boolean facts.
Never send raw details, user text, identifiers, paths or episode titles.
Review telemetry fields and data provenance whenever adding an event.

## Product direction

Preserve spaced retrieval, the Anki bridge, motivation through autonomy
and competence, and evidence-based progression toward conversation.
Choose language-specific analyzers and preserve current Japanese and
Spanish learning behavior. Explain design tradeoffs with evidence.
Record durable decisions in the owning reference. Keep temporary plans,
fix logs and QA reports in issues or pull requests. Explain constraints
and surprising failures in comments. Remove obsolete implementations.
