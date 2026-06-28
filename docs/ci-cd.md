# CI/CD

Two GitHub Actions workflows — one per deploy target — each handle both
production (merge to `main`) and PR previews:

| Workflow | Production (push to `main`) | Preview (PR) |
|---|---|---|
| [`deploy-cloud.yml`](../.github/workflows/deploy-cloud.yml) | Cloud Build → image → `gcloud run deploy` → `/health` check (paths: `crates/**`, `Cargo.*`, `cloudbuild.yaml`) | **opt-in:** label a PR `backend preview` → tagged, no-traffic revision (`pr-N---…run.app`); tag removed on close |
| [`deploy-web.yml`](../.github/workflows/deploy-web.yml) | `pnpm build` → Firebase Hosting live channel (paths: `apps/web/**`, `packages/{ui,shared}/**`, `firebase.json`) | **automatic:** every PR → Firebase preview channel, URL commented |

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

## GitHub secrets to create

Repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `GCP_WIF_PROVIDER` | `projects/503292349846/locations/global/workloadIdentityPools/github/providers/github` |
| `GCP_DEPLOY_SA` | `gh-deploy@savi-languages-prod.iam.gserviceaccount.com` |
| `FIREBASE_SERVICE_ACCOUNT` | contents of the `gh-firebase` key JSON (below) |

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
