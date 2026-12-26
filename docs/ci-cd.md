# CI/CD

The [workflow files](../.github/workflows/) define which events and paths
trigger each job. The main suite and the PR checks have different scopes.

| Workflow | Main or manual run | Pull request |
|---|---|---|
| [`test.yml`](../.github/workflows/test.yml) | the cheap tier on every merge; the macOS + Windows tier only when the merge touched platform code — see [Tests, and what they cost](#tests-and-what-they-cost) | none — see [PR checks](#pr-checks) |
| [`deploy-cloud.yml`](../.github/workflows/deploy-cloud.yml) | `cargo check` (both feature sets) + Cloud Build → image → `gcloud run deploy` → `/health` check (paths: `crates/**`, `Cargo.*`, `cloudbuild.yaml`) | **opt-in:** label a PR `backend preview` → tagged, no-traffic revision (`pr-N---…run.app`); tag removed on close |
| [`deploy-web.yml`](../.github/workflows/deploy-web.yml) | `pnpm build` → Firebase Hosting live channel (paths: `apps/web/**`, `packages/{ui,shared}/**`, `firebase.json`) | **automatic** on eligible ready PRs → Firebase preview channel, URL commented |
| [`release-desktop.yml`](../.github/workflows/release-desktop.yml) | **on a merged PR only**, and only when the version moved: builds the Tauri app for macOS + Windows x64 (+ Windows on Arm, on request) → one GitHub Release, tagged `v<version>` | none — see [below](#why-no-desktop-build-on-prs) |
| [Heard receipts](../.github/workflows/heard-receipts.yml) | matching backend paths | backend tests on matching paths, including drafts |
| [Native mobile](../.github/workflows/native-mobile.yml) | manual dispatch only | Android and iOS builds on matching, ready PRs |
| [PR checks](../.github/workflows/preflight.yml) | none | ready PRs, including new pushes |
| [PR verification](../.github/workflows/pr-verification.yml) | none | ready PRs, description changes and review events |
| [Review request](../.github/workflows/request-review.yml) | none | requests review for eligible PRs |

Web previews are automatic (a cheap static build); backend previews are
label-gated (each is a full Rust build) — see below.

**Runtime secrets stay on the services, not in CI.** `gcloud run deploy --image`
preserves the current revision's env vars, so `DATABASE_URL` / `SUPABASE_JWKS_URL`
are never handled by GitHub Actions. The web build needs no `VITE_SAVI_API_URL`
(same-origin proxy). So CI only needs *deploy* credentials, below.

**Scale-to-zero is explicit, not inherited (SV-51).** Both `gcloud run deploy`
calls in `deploy-cloud.yml` (and the manual command in
[`crates/savi-cloud/README.md`](../crates/savi-cloud/README.md)) pass
`--min-instances=0`. Unlike env vars, an *unspecified* scaling flag doesn't
reset to a platform default on redeploy — it carries forward whatever the
previous revision had, so a one-off manual change (Console, `gcloud run
services update`, anyone with project access) drifts the service away from
scale-to-zero with nothing to catch it on the next merge. Pinning the flag
makes every CI deploy actively re-assert it instead.

## Tests, and what they cost

The free tier is 2,000 minutes a month, and on a private repo a minute is not
a minute: **macOS is billed 10×, Windows 2×**, ubuntu 1×. Before SV-51 every
push to every PR ran the Rust suite on both a macOS and a Windows runner —
about 65 billed minutes per push, and the month's allowance was gone by the
14th (September 2026: macOS 127 real minutes = 1,275 billed, Windows 273 =
546, ubuntu 202). So `test.yml` has two tiers:

| Tier | Jobs | Runs | Billed |
|---|---|---|---|
| cheap | `rust (ubuntu)`, `typescript`, `mobile review` | every merge | ~10–15 min |
| platform | `rust (macos-latest)`, `rust (windows-latest)` | when the `platform gate` job says so | ~55 min |

**The cheap tier** is `savi-core` (with its `--release` perf guard),
`savi-cloud --features postgres` (it deploys to Linux, so this is the right
host for it — it used to run on macOS at 10×), `savi-study`, `version:check`,
`test:scripts`, and a `cargo check` of `savi-daemon` for
`x86_64-pc-windows-gnu`. That last one is the daemon's only appearance on an
ordinary merge: **the daemon's tests do not run on Linux** — it does not even
compile there ([`ambient.rs`](../crates/savi-daemon/src/ambient.rs) gates
`host_tz_offset_min` on `cfg(unix)` while `libc` is a macOS-only dependency;
found by SV-51 and left alone, since Linux is not a daemon target). The
cross-check compiles it for Windows instead, `cfg(windows)` arms and all, so
a compile error in shared daemon code is still caught at 1×; a *failing
daemon test* is not, until the platform tier runs.

**The platform tier runs `savi-core` and `savi-daemon` tests on the two
shipping hosts** — the real Core Audio tap on macOS, the WASAPI one on MSVC —
and only when the change could plausibly behave differently per host. The
rule is
[`platform-gate.sh`](../.github/scripts/platform-gate.sh) (its tests run in the
gate job itself), and it says yes when any of these hold:

- the diff touches a **platform-sensitive path**: `crates/savi-daemon/src/tap*`,
  the daemon's `Cargo.toml` and examples, any crate's `build.rs`,
  `apps/desktop/src-tauri/**`, `scripts/**`, or the gate/workflow itself;
- the diff touches a file that **contains a platform `cfg`** on either side of
  the change — `#[cfg(windows)]`, `#[cfg(target_os = "macos")]`,
  `cfg!(unix)`, `#[cfg_attr(windows, …)]` — found by content, so a new
  `cfg(windows)` in a file nobody listed still counts;
- the run was started by hand (*Run workflow*).

It diffs the merge against the previous tip of `main`, so a merge whose diff
never touched platform code does not pay for both hosts.

**The trade, stated plainly.** On an ordinary merge the daemon is compiled but
its tests are not run, and a change *outside* those paths that breaks only on
a real macOS or Windows host is found at release time — the release workflow
compiles both. When a change is the kind where that risk is worth ~55 billed
minutes to rule out — daemon logic with no `cfg` in it, say — start the
workflow by hand (*Run workflow*). If that turns out to be most daemon changes,
adding `crates/savi-daemon/**` to the gate's path list is a one-line change;
it was left out because it would fire on most weeks' work.

Everything else in CI is already ubuntu and cheap: the web preview and the
cloud `cargo check` are 1–2 real minutes each per run. Every job has a
`timeout-minutes` so a hung runner cannot spend an hour of 10× time.

**Draft PRs get no previews** (`deploy-cloud.yml`, `deploy-web.yml` — SV-51).
A draft is explicitly "not ready for review," and a WIP push there costs the
same minutes as any other. The web preview job checks
`github.event.pull_request.draft == false`, and `deploy-cloud`'s backend
preview requires it in `IS_PREVIEW`, so a PR labeled `backend preview` while
still a draft does not get one built until it's marked ready. Both workflows
add `ready_for_review` to `types` so marking a PR ready re-triggers them even
with no new commit — without it, that transition fires no `pull_request`
event at all, and a draft-opened PR would sit without a preview until its next
push.

### PR checks

The script suite runs the [hygiene rules](README.md#the-docs) on the full
tree, including unchanged references to deleted files. Check the meaning
of comments, ownership and historical evidence during review.

**Soak preflight** runs on each ready PR and new push. It checks the
candidate merge, while **Soak evidence and approval** checks the PR head.
Editing the PR description or submitting, editing or dismissing a review
refreshes the latter check separately.

| Area | Executable checks | Review still needed |
| --- | --- | --- |
| Repository | Version sync, line endings, workspace Rust formatting, Prettier on changed files, script tests including width, comment and Coast checks, Python utility tests | Whether documentation and explanatory comments add value |
| Architecture | `pnpm lint:architecture` checks direct Cargo dependencies, JS/TS source imports and runtime package dependencies. Shared packages cannot import host apps. Capacitor and Tauri imports belong to their respective hosts. | Runtime paths, aliases, interface compatibility, duplicate implementations and whether to extract an abstraction |
| Shared contracts | `pnpm typecheck` runs in the three apps, UI and shared package. Shared DTOs compile without browser or Node globals. | Backward-compatible serialization across clients and Rust, including old clients |
| UI | Frontend changes run Coast contracts and Studio comparisons of Library and Stats on small phone and desktop. The full browser suite includes six projects. | New screens outside those references, actual usability, hardware and content variations |
| Behavior | The paired repair tool validates a failing reproduction and a passing compatibility case when invoked. The full Tests workflow runs on main or manual dispatch. | Choose meaningful cases, verify the reason for failure and inspect affected callers. CI cannot infer whether a fix addresses the actual bug. |
| PR evidence | The description must contain the full tested head SHA, a GitHub attachment URL, scope, checks and compatibility. One independent GitHub user must approve that head, with no outstanding change requests in the latest decisive reviews. | Play the clip, check privacy, confirm the platform, actions and resulting state, and evaluate the substance of the review. A URL cannot prove its content. |

**Local coverage.** Run `pnpm test` for the workspace checks, the four
Cargo suites, TypeScript tests and Playwright. `--quick` skips the Cargo
test suites and `--no-mobile` omits Playwright. Real-device behavior,
database-backed CI tests, native builds, the offline web build and Python
checks need separate verification.

Use `pnpm test:desktop-shell` on a supported host or enable the desktop
shell input in manual Tests for both hosts. This runs the Tauri library
tests including cloud sync and startup recovery. It can fetch FFmpeg and
compile Whisper, so routine pushes skip it.

The workspace manager coordinates writers who use it. It cannot prevent
manual edits or enforce the rule to get permission before publishing.

**Limits of static checks.** The comment scan covers selected standalone
`//` statements and literal boolean setter narration in maintained JS/TS,
Rust, Swift, Java and Kotlin sources. Deciding whether a comment is worth
adding stays with the writer. When in doubt, leave it out. Coast rules
apply inside the shared kit and to CSS and JSX/TSX that reference Coast.
Reviewers should look for new UI that bypasses those conventions.

Use the [PR template](../.github/pull_request_template.md). Keep each field
on one line and put extra detail below. Attach only a reviewed synthetic
recording suitable for everyone with PR access. For infrastructure changes
use the closest observable app flow and explain the limitation. On a new
commit refresh the recording, validation and approval. Keep private data
and raw test artifacts out of the PR. The check never downloads a clip.

The full suite also tests the built web shell offline. Native mobile CI
runs Android tests, lint and a QA build, plus the two Swift package test
suites and iOS QA build on matching PRs. A native simulator build does
not cover real-device capture or background operation. The mobile QA
reading entry point may reuse the web reading fixture. Production imports
across host apps remain forbidden.

**Repository settings.** After these jobs have run, require both named
checks in the main ruleset. Enable stale approval dismissal, approval of
the latest push and conversation resolution. Protect edits to workflow
and validation code through independent review. Without required checks,
a red job alone cannot prevent merging. Use manual Tests on the candidate
branch and verify its SHA for full premerge coverage, including platform
jobs, before merging. A successful preview alone cannot establish this.

## Backend previews

Add the **`backend preview`** label to a PR (create the label once in
Repo → Issues → Labels) to deploy that PR's code as a **tagged, no-traffic**
Cloud Run revision with its own URL. It scales to zero — cost is just the build —
and rebuilds on each push while the label is set; closing the PR removes the tag.
The preview inherits the live service's env vars, so it talks to the **prod
Supabase** — use a throwaway user. Only same-repo PRs can deploy one (GitHub
withholds secrets from fork PRs), and the label is a manual gate.

## Desktop releases

Merging a PR into `main` builds the desktop app for the two proven
architectures and publishes them into one GitHub Release tagged `v<version>`.
Nothing to trigger by hand: bump the global semver as part of the change
(which [CLAUDE.md](../CLAUDE.md) already asks for) and the merge ships it. A
release costs roughly 110 billed minutes (macOS ~5 real minutes with a warm
whisper.cpp cache = ~55, Windows x64 ~26 = ~52).

| Runner | Target | Bundles | |
|---|---|---|---|
| `macos-latest` | `aarch64-apple-darwin` | `.app`, `.dmg` | required |
| `windows-latest` | `x86_64-pc-windows-msvc` | `.exe` (NSIS), `.msi` | required |
| `windows-11-arm` | `aarch64-pc-windows-msvc` | `.exe` (NSIS) | **opt-in**, tolerated |

Each triple is named explicitly rather than inherited from the runner's
default. It changes nothing today — each is its runner's host — but it means
the shipped architecture is decided by this workflow, not by whatever
`macos-latest` and `windows-latest` point at next year. This is also the only
way to build every platform without owning every machine, since `tauri build`
cannot cross-compile.

**Windows on Arm** is built natively, not cross-compiled from the x64 runner:
whisper.cpp is a C++ build and a native toolchain is one less thing to be
wrong. `windows-11-arm` became available to private repositories in January
2026 and its image already carries CMake and VS 2022's ARM64 MSVC tools.
Two consequences worth knowing:

- **NSIS only.** MSI is produced by WiX v3, which has no ARM64 support, so
  that leg passes `--bundles nsis`. Leaving MSI in would fail the job at the
  bundling step, *after* the whole thing had compiled.
- **Opt-in** (SV-51). A merge does not build it. It has failed on every
  release so far, at ~15 real minutes of a 2× runner each time, so it now
  runs only from *Actions → Release desktop app → Run workflow* with
  **`include_arm`** ticked. The `publish` job's summary notes when a release
  went out without it. The legs are listed in the `gate` job (as JSON it
  filters with `jq`, because a YAML matrix cannot drop an entry
  conditionally) — remove the filter there once the leg has produced a good
  build.
- **Tolerated, not required** (`continue-on-error`) when it does run: a
  failure in it must not stop macOS and Windows x64 from shipping. It is loud
  in the Actions UI either way. Flip `optional` to `false` once it has run
  green.

Not built: Linux (no capture adapter), Intel macOS, 32-bit x86.

**The version is the gate.** The workflow reads the root `package.json` and
releases only if `v<version>` has no tag yet. A merge that didn't bump the
version simply skips the build — which is what keeps docs-only and follow-up
PRs from each minting a release, and what makes the whole thing idempotent if
it ever runs twice.

**Both platforms land together.** Each runner uploads into the same *draft*
release; a final job publishes it once both have finished. Nobody sees a
release with only half its downloads. If one platform fails, the draft stays a
draft with whatever landed — fix and re-run the workflow (`Actions` →
`Release desktop app` → `Run workflow`), which is also the escape hatch for a
runner hiccup, since re-merging a PR is not an option.

**The builds are unsigned.** Gatekeeper and SmartScreen both object on first
launch; the release body says how to get past each. Developer ID notarization
and Authenticode signing are productization tasks.

### Why no desktop build on PRs

A full build is whisper.cpp compiled from source, twice — it is the most
expensive thing in this repo's CI by a wide margin, and it would run on every
push to every PR. The tradeoff is real and worth naming: a change that breaks
*only* the bundling step (an icon, a capability entry, a `tauri.conf.json`
field) is found at release time rather than at merge time. Everything that
breaks the *code* is still caught earlier, on merge, by `cargo test` and, for the Windows
half specifically, by `cargo check --target x86_64-pc-windows-gnu` (see
[windows.md](windows.md)). If bundle-level breakage ever actually happens,
adding a `pull_request` trigger with a `paths` filter on `apps/desktop/**` is a
four-line change.

## GitHub secrets to create

Repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `GCP_WIF_PROVIDER` | `projects/503292349846/locations/global/workloadIdentityPools/github/providers/github` |
| `GCP_DEPLOY_SA` | `gh-deploy@savi-languages-prod.iam.gserviceaccount.com` |
| `FIREBASE_SERVICE_ACCOUNT` | contents of the `gh-firebase` key JSON (below) |

## GitHub variables

Same screen, the **Variables** tab. These are *not* secrets — every one of them
ships inside the client bundle anyway (like a Firebase web config); they live
here only because `.env` files are gitignored, so CI has to inject them or the
build produces a config-less app.

| Variable | Used by | Needed? |
|---|---|---|
| `VITE_SUPABASE_URL` | web, desktop | **yes** — no login without it |
| `VITE_SUPABASE_ANON_KEY` | web, desktop | **yes** — no login without it |
| `SAVI_CLOUD_RUN_HOST` | web previews | only for backend previews (above) |
| `VITE_SAVI_API_URL` | desktop | optional — defaults to `https://savi.tianxiaocao.com`. Set it only to point releases somewhere else, and update the Tauri HTTP capability allowlist to match |
| `VITE_POSTHOG_KEY` | web, desktop | optional — unset means analytics are off, not broken |
| `VITE_POSTHOG_HOST` | web, desktop | optional — as above |

## One-time GCP setup — Cloud Run (keyless, Workload Identity Federation)

No long-lived key: GitHub mints short-lived tokens, and only *this repo* can
impersonate the deploy SA (the `attribute-condition` enforces it).

```bash
PROJECT=savi-languages-prod
PROJECT_NUM=503292349846
REPO=Savi-Languages/savi
SA="gh-deploy@${PROJECT}.iam.gserviceaccount.com"

# 1. Deploy service account + roles.
gcloud iam service-accounts create gh-deploy --project="$PROJECT" \
  --display-name="GitHub Actions deployer"
for ROLE in roles/run.admin roles/cloudbuild.builds.editor roles/storage.admin \
            roles/artifactregistry.writer roles/iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="serviceAccount:${SA}" --role="$ROLE"
done

# 2. Workload Identity pool + GitHub OIDC provider (restricted to the repo).
gcloud iam workload-identity-pools create github --project="$PROJECT" \
  --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc github \
  --project="$PROJECT" --location=global --workload-identity-pool=github \
  --display-name="GitHub" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='${REPO}'"

# 3. Let the repo's workloads impersonate the deploy SA.
gcloud iam service-accounts add-iam-policy-binding "$SA" --project="$PROJECT" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUM}/locations/global/workloadIdentityPools/github/attribute.repository/${REPO}"
```

`GCP_WIF_PROVIDER` is the provider resource path in step 2 (the value in the
table above); `GCP_DEPLOY_SA` is `$SA`.

## One-time GCP setup — Firebase Hosting

The Firebase deploy action needs a service-account **key** (it has no WIF path):

```bash
PROJECT=savi-languages-prod
FSA="gh-firebase@${PROJECT}.iam.gserviceaccount.com"
gcloud iam service-accounts create gh-firebase --project="$PROJECT" \
  --display-name="GitHub Firebase deploy"
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${FSA}" --role=roles/firebasehosting.admin
# Lets Hosting validate the /v1 → Cloud Run rewrite at deploy time.
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${FSA}" --role=roles/run.viewer
gcloud iam service-accounts keys create /tmp/gh-firebase.json --iam-account="$FSA"
# Paste /tmp/gh-firebase.json into the FIREBASE_SERVICE_ACCOUNT secret, then:
rm /tmp/gh-firebase.json
```

(Shortcut: `firebase init hosting:github` creates this SA + secret for you, but
it also writes its own workflow — delete that and keep `deploy-web.yml`, and
match the secret name.)

## First run

Workflows activate once merged to `main`. To test before relying on a merge,
use the **Run workflow** button (both have `workflow_dispatch`). A green run
ends with the Cloud Run `/health` check or the Firebase live-channel URL.
