# Soak

The product is called Soak. The repository, package names and existing installations still use Savi. Start with the [docs guide](docs/README.md#which-docs-to-use) or the [contributor instructions](AGENTS.md).

Language-learning app for self-directed adult learners. The desktop app passively captures system audio, transcribes it on device, and turns what you actually listen to into learning data. It also closes the loop the other way: subtitle-fidelity capture of what you watch (browser extension), condensed into dialogue-only audio you re-listen to on your phone — with passive listening counted back into your vocabulary model. See [CLAUDE.md](CLAUDE.md) for architecture, hard constraints, and decided-against tech paths, and [docs/learning/immersion-loop-design.md](docs/learning/immersion-loop-design.md) for the approved capture + re-listen design (2026-06-10).

The Reading library accepts text, PDF, subtitle/JSON, and original-audio imports. Its Japanese reader combines hiragana furigana, offline JMdict lookup, RTK kanji stories, sentence playback and translation, known-word actions, and Anki/JSON export while keeping reading and listening positions in the same Savi account. See the [Reading parity and delivery record](docs/reading/ondoku-reading-parity.md) for the feature matrix, verification evidence, and explicit limits.

## Layout

- `crates/savi-core` — plain Rust library: event types, per-language analyzers, Level-2 projections (never depends on Tauri/UI)
- `crates/savi-study` — shared dictionary, kanji, card-rendering, and study-prompt logic used by the daemon and cloud
- `crates/savi-daemon` — the daemon: localhost API, Level-1 capture, a local SQLite outbox the client drains to the cloud (holds no cloud credential)
- `crates/savi-cloud` — all-Rust (axum) cloud: Postgres source-of-truth, Level-2 via savi-core, Supabase JWT auth
- `apps/desktop` — Tauri 2 shell: the shared UI as a cloud client + the embedded daemon (re-listen + outbox push)
- `apps/mobile` — Capacitor iOS/Android hosts: the shared UI plus native session, media, storage, transcription, capture, and sharing bridges
- `apps/web` — browser client: the shared UI pointed at the cloud
- [`apps/extension/`](docs/development/browser-extension.md) — browser extension and
  embedded player. Run `pnpm extension dev` after the root install.
- `packages/ui` — shared learning UI + `ApiClient` SDK + auth helpers (a pure library; all three app hosts render it)
- `packages/shared` — TS mirrors of Rust event/stats types

See [CLAUDE.md](CLAUDE.md) for the full architecture and the cloud-centric restructure.

## Commands

Install stable Rust with rustup and use Node 22, as in CI. Use the pnpm version pinned in `package.json`. On macOS or Linux, run `source "$HOME/.cargo/env"` if your shell cannot find Cargo.

The desktop app builds on **macOS and Windows** — see
[docs/development/windows.md](docs/development/windows.md) for the Windows toolchain, what the port
does differently, and what it cannot do.

### Build and check clients together

Use Node 22 and the pnpm version pinned in the root package. Run
`pnpm install --frozen-lockfile` once at the repository root. The WXT
extension and its embedded player share the workspace lockfile.

| Client | Host and configuration | Local build | Smoke check |
| --- | --- | --- | --- |
| [Web](apps/web/) | Windows, macOS or Linux, [shared settings](apps/.env.example) | `pnpm build:web` | `pnpm --filter @savi/web test:offline` |
| [Desktop](apps/desktop/) | Windows or macOS, [desktop settings](apps/desktop/.env.example) | `pnpm build:desktop` | `pnpm test:desktop-shell` and launch the bundle |
| [Android](apps/mobile/) | Windows, macOS or Linux, SDK 36 and JDK 21 | `pnpm build:android --qa` | [Device flows](docs/mobile/QA.md) |
| [iOS](apps/mobile/) | macOS with Xcode and iOS Simulator | `pnpm build:ios --qa` | [Simulator flows](docs/mobile/QA.md) |
| [Extension](docs/development/browser-extension.md) | Windows, macOS or Linux with Chromium | `pnpm extension build` | `pnpm check:clients extension` |

### Client entry points

Use the root install above for all five clients. Use synthetic fixtures for QA checks. Keep production accounts and private recordings out of smoke tests.

| Client | Entry point | Configuration |
| --- | --- | --- |
| Web | [`main.tsx`](apps/web/src/main.tsx) | [Setup](apps/.env.example) |
| Desktop | [`main.tsx`](apps/desktop/src/main.tsx) | [Setup](apps/desktop/.env.example) |
| Android | [`MainActivity.java`](apps/mobile/android/app/src/main/java/com/savilanguages/mobile/MainActivity.java) | [Setup](apps/mobile/README.md) |
| iOS | [`AppDelegate.swift`](apps/mobile/ios/App/App/AppDelegate.swift) | [Setup](apps/mobile/README.md) |
| Extension | [`background.ts`](apps/extension/src/entrypoints/background.ts) | [Setup](apps/extension/wxt.config.ts) |

The desktop shell starts in [Rust](apps/desktop/src-tauri/src/main.rs). Both mobile hosts load [the same React client](apps/mobile/src/main.tsx). The QA build selects the separate `.qa` application ID and does not require Supabase settings. That ID alone does not isolate the network. Use the bundled fixtures with external access disabled. For an ordinary mobile build, follow the [mobile configuration example](apps/mobile/README.md).

For the extension, run `pnpm extension build` and load `apps/extension/.output/chrome-mv3` in a temporary Chromium profile. Keep the [upstream notices](apps/extension/LICENSE.md) with the package and follow the [asbplayer update instructions](docs/development/browser-extension.md) when updating the import.

On macOS, run `pnpm build:ios --qa` followed by `node scripts/ios-qa-smoke.mjs` with Xcode and an iPhone simulator runtime installed. This creates a temporary simulator, checks the rendered QA toolbar using local text recognition and removes the simulator. Manual Native mobile builds also run this check when iOS is selected.

Record native launches separately. An unrun check in `pnpm check:clients` remains open even when the build succeeds.

To check several clients from the same revision, run
`pnpm check:clients web desktop android` or supply any combination of
`web`, `desktop`, `android`, `ios` and `extension`. Install Chromium
with `pnpm --filter @savi/web exec playwright install chromium` for the
web and extension checks.
The command checks versions first, runs builds serially and prints the
commit, dirty flag, host, build and smoke results. Mobile uses the isolated
QA variant. Chromium checks the offline web shell and unpacked extension
in temporary profiles. Extension checks also exercise video word study,
tutorial playback and the synthetic Spotify transcript. Native launch,
video capture and cross-client playback still need separate checks.

For cross-client verification use a disposable test account. Capture the
same phrase at two times, open the second occurrence on desktop and save
its position. Resume and review on mobile. Repeat after upgrading a copy
of the fixture library and check the timestamp, bookmarks and item count.

Setup & testing:

```sh
pnpm install            # once; run `pnpm approve-builds` if scripts were ignored
cargo test -p savi-core # fast Rust test loop
pnpm test:scripts       # build/release script arg logic
pnpm build:desktop      # unsigned bundle for THIS machine
pnpm build:macos        # .dmg         — only on a Mac (10.15+)
pnpm build:windows      # .exe + .msi  — only on Windows (10 1809+)
pnpm build:web          # build web
```

`tauri build` always targets the machine it runs on and cannot cross-compile
(native bundlers, native whisper.cpp toolchain), so `build:macos` and
`build:windows` refuse to run on the wrong OS rather than quietly building the
other platform's bundle. To get **both** without two machines, merge a PR that
bumps the version — CI builds them into a GitHub Release.

macOS builds produce the `.dmg` only. Tauri would otherwise also leave
`target/release/bundle/macos/Savi.app` behind — a ~139MB duplicate of what the
DMG already contains, since a DMG is just a container wrapping that same
`.app`. Nothing in the dev loop reads it (`tauri dev` runs the binary from
`target/debug/` and never bundles). Pass `pnpm build:macos --with-app` to keep
it, for launching a fresh build without mounting the DMG first.

Local run with local backend:
```sh
pnpm dev:local:desktop  # run desktop app
pnpm dev:local:web      # run web app
```
Add a trailing `--db` to the above commands to link to the prod Supabase database.

The web app builds and registers the service worker by default, so a dev
session uses production's audio path — the `/drive-audio` range proxy. Add
`--no-sw` to run without it (the desktop-style blob audio path):

```sh
pnpm dev:local:web --db --no-sw
```

Local run with the deployed prod backend:
```sh
pnpm dev:prod:desktop  # run desktop app
pnpm dev:prod:web      # run web app
```

Local run with the throwaway dev cloud in Singapore, on the REAL database.
`--db` is required. It redeploys that cloud first if its code differs from this
checkout, which needs a logged-in gcloud CLI and takes about 4 minutes:
```sh
pnpm dev:remote:desktop --db  # run desktop app
pnpm dev:remote:web --db      # run web app
```

## Deployment & CI

- **Cloud** (`savi-cloud`) runs on Google Cloud Run; **web** (`apps/web`) on Firebase Hosting at <https://savi-languages-prod.web.app>, which also proxies `/v2/**` to the cloud (same origin — no CORS).
- **Merge to `main` auto-deploys** both, via GitHub Actions ([deploy-cloud.yml](.github/workflows/deploy-cloud.yml), [deploy-web.yml](.github/workflows/deploy-web.yml)).
- **The desktop app ships on merge too** ([release-desktop.yml](.github/workflows/release-desktop.yml)): a merged PR that bumped the global semver builds macOS (Apple Silicon), Windows x64, and optionally Windows on Arm into one GitHub Release tagged `v<version>`. Not notarized (macOS is ad-hoc signed, see [docs/development/ci-cd.md](docs/development/ci-cd.md)) — keep platform security checks enabled.
- **PR previews:** every PR gets a Firebase preview channel automatically; add the **`backend preview`** label to a PR to also spin up a no-traffic Cloud Run preview. Setup + details in [docs/development/ci-cd.md](docs/development/ci-cd.md).

## Domains & URLs

The API's canonical address is **`https://savi.tianxiaocao.com`** — a Firebase
Hosting **custom domain** whose `/v2/**` rewrite targets Cloud Run **by
`serviceId`** ([firebase.json](firebase.json)). Clients (desktop, dev scripts,
prod web same-origin) all use the domain, never the raw `run.app` URL. The
domain mapping itself lives OUTSIDE the repo: Firebase Console → Hosting →
Custom domains, plus DNS records at the domain's DNS host.

The raw Cloud Run host appears in exactly one place — the GitHub Actions
variable **`SAVI_CLOUD_RUN_HOST`** — because PR-preview **tagged revisions**
(`https://pr-N---<host>`) are only reachable directly; the proxy always hits
the live revision. Do NOT set it to the domain (backend previews would silently
test against production).

### Checklist: switching the custom domain

1. **Firebase Console** — Hosting → Custom domains → add the new domain to the
   `savi-languages-prod` site; complete DNS verification + `A`/`AAAA` records at
   the DNS host. (The old domain can stay connected during the transition.)
2. **Supabase** — Auth → URL Configuration: update the **Site URL** (+ redirect
   allowlist) if email confirmation / magic links are on.
3. **Repo** — replace the domain in:
   - [package.json](package.json) `dev:prod:*` scripts
   - [apps/desktop/.env.example](apps/desktop/.env.example) + each machine's
     `apps/desktop/.env.local`
   - the Tauri HTTP scope:
     [apps/desktop/src-tauri/capabilities/default.json](apps/desktop/src-tauri/capabilities/default.json)
4. **Unchanged:** `SAVI_CLOUD_RUN_HOST` (see above) and the cloud's CORS
   allowlist (it lists the `*.web.app` preview origins; prod is same-origin, so
   the vanity domain never appears in it).

### Checklist: Cloud Run changes

Clients need **no** edits in any of these cases (the domain re-resolves via the
`serviceId` rewrite):

| Change | Update |
| --- | --- |
| New revision / redeploy / new URL hash | nothing |
| Service **renamed** | `serviceId` in [firebase.json](firebase.json); `SERVICE` in [deploy-cloud.yml](.github/workflows/deploy-cloud.yml); `SAVI_CLOUD_RUN_HOST` |
| **Region** moved | `region` in [firebase.json](firebase.json); `REGION` in deploy-cloud.yml; `SAVI_CLOUD_RUN_HOST` (the host embeds the region) |
| Image repo moved | `IMAGE_BASE` in deploy-cloud.yml + the README deploy snippet (`IMG_REGION`) |
