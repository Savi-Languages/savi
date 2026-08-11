# CI/CD

Three GitHub Actions workflows. Two deploy the always-on services and handle
both production (merge to `main`) and PR previews; the third ships the desktop
app, which is downloaded rather than deployed and so only runs on a merge.

| Workflow | Production (push to `main`) | Preview (PR) |
|---|---|---|
| [`deploy-cloud.yml`](../.github/workflows/deploy-cloud.yml) | Cloud Build → image → `gcloud run deploy` → `/health` check (paths: `crates/**`, `Cargo.*`, `cloudbuild.yaml`) | **opt-in:** label a PR `backend preview` → tagged, no-traffic revision (`pr-N---…run.app`); tag removed on close |
| [`deploy-web.yml`](../.github/workflows/deploy-web.yml) | `pnpm build` → Firebase Hosting live channel (paths: `apps/web/**`, `packages/{ui,shared}/**`, `firebase.json`) | **automatic:** every PR → Firebase preview channel, URL commented |
| [`release-desktop.yml`](../.github/workflows/release-desktop.yml) | **on a merged PR only**, and only when the version moved: builds the Tauri app for macOS + Windows x64 + Windows on Arm → one GitHub Release, tagged `v<version>` | none — see [below](#why-no-desktop-build-on-prs) |

Web previews are automatic (a cheap static build); backend previews are
label-gated (each is a full Rust build) — see below.

**Runtime secrets stay on the services, not in CI.** `gcloud run deploy --image`
preserves the current revision's env vars, so `DATABASE_URL` / `SUPABASE_JWKS_URL`
are never handled by GitHub Actions. The web build needs no `VITE_SAVI_API_URL`
(same-origin proxy). So CI only needs *deploy* credentials, below.

## Backend previews

Add the **`backend preview`** label to a PR (create the label once in
Repo → Issues → Labels) to deploy that PR's code as a **tagged, no-traffic**
Cloud Run revision with its own URL. It scales to zero — cost is just the build —
and rebuilds on each push while the label is set; closing the PR removes the tag.
The preview inherits the live service's env vars, so it talks to the **prod
Supabase** — use a throwaway user. Only same-repo PRs can deploy one (GitHub
withholds secrets from fork PRs), and the label is a manual gate.

## Desktop releases

Merging a PR into `main` builds the desktop app for three architectures and
publishes them into one GitHub Release tagged `v<version>`. Nothing to trigger
by hand: bump the global semver as part of the change (which
[CLAUDE.md](../CLAUDE.md) already asks for) and the merge ships it.

| Runner | Target | Bundles | |
|---|---|---|---|
| `macos-latest` | `aarch64-apple-darwin` | `.app`, `.dmg` | required |
| `windows-latest` | `x86_64-pc-windows-msvc` | `.exe` (NSIS), `.msi` | required |
| `windows-11-arm` | `aarch64-pc-windows-msvc` | `.exe` (NSIS) | tolerated |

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
- **Tolerated, not required** (`continue-on-error`). That leg has never run
  green here; until it does, a failure in it must not stop macOS and Windows
  x64 from shipping. It is loud in the Actions UI either way. Flip `optional`
  to `false` in the matrix once it has produced a good build.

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
field) is found at release time rather than at review time. Everything that
breaks the *code* is still caught earlier by `cargo test` and, for the Windows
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
