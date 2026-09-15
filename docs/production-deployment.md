# Production deployment policy

Production code must be the result of a PR merged into `main`. Release it through
`.github/workflows/deploy-cloud.yml`; a developer merges the PR. An open/draft PR,
a tested feature branch, or approval to "deploy the endpoint" does not authorize
skipping the merge. Agents must also follow [AGENTS.md](../AGENTS.md).

## Normal release

1. Implement and test on a feature worktree, then push the branch for PR review.
2. A developer merges the PR into `main`.
3. For backend paths, CI runs the guard tests and both Rust feature checks. The
   deployment job requires those checks to succeed before requesting Google
   credentials. The guard verifies the workflow event, `refs/heads/main`, clean
   checkout, current GitHub `main` SHA, and a merged PR whose result is that SHA.
4. CI builds a `git archive` of that exact commit in Cloud Build, rechecks the
   source after the build, deploys, and verifies `/v2/health`.
5. Report the PR, source SHA, workflow result, revision, and actual traffic.

Manual workflow dispatch is for retrying **current main** only. A stale workflow
rerun, feature-branch dispatch, direct push without a merged PR, mismatched
checkout, or failed evidence lookup stops the deployment. Fix failed CI through
a PR; never replace it with local `gcloud`/Console/API deployment.

The source check uses GitHub's [commit-to-PR API](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit)
and verifies `merge_commit_sha`, supporting merge, squash, and rebase merge
results. It is a release-source check, not proof that a human approved the PR.

## Previews and emergencies

The existing `backend preview` label creates a tagged revision with zero live
traffic, through CI only. Never promote it to production. It uses the production
service and database credentials: migrations and authenticated writes can affect
production even at zero traffic. Use isolated local data for development tests;
do not treat a tagged URL as an isolated staging database.

A rollback or emergency bypass requires an explicit instruction naming the
exception and the exact target revision/commit. Prepare the source PR/SHA,
service/project, traffic change, migration/data effects, checks and rollback
target before asking. Broad endpoint/deployment approval does not waive policy.

## Enforcement limits and activation

These workflow checks become active after this change is merged. Rules in this
branch do not automatically update older worktrees. The current user instruction
against direct deployments applies immediately to this task.

On September 15, 2026, the live service was still running unmerged source
`d5a601c0f46baed3395b47f9169c1c0ed931542b`. **Reconcile/review the live Reading and
mobile backend changes before merging this policy:** changing the workflow
triggers a production deployment of `main`, which may otherwise remove features
that were deployed directly. This policy change itself performs no rollout.

The live permissions audit found:

- The local Google identity has `roles/owner` on `savi-languages-prod`. It can
  bypass workflow checks. This change does not revoke the user's account access.
- Backend preview and production jobs use the same CI deploy identity. Cloud Run
  [service update permissions](https://docs.cloud.google.com/run/docs/reference/iam/permissions)
  do not provide a separate "deploy preview but never change traffic" permission.
- GitHub rejected branch-protection/ruleset access for this private repository
  with a plan-upgrade requirement. There is no new server-enforced PR gate here.

Full access-level enforcement requires a separate, approved IAM change: give
automation a read-only identity, retain a separate human recovery administrator,
restrict the production CI identity to the main deployment workflow, and move
previews to a separate service with isolated credentials. Review existing IAM
bindings and Workload Identity claims before applying that change. Do not remove
the only recovery/admin route or silently break preview builds.

The guard is not tamper-proof: a privileged actor can edit/remove it, spoof local
workflow variables, or bypass it with the Cloud API. Do not claim IAM enforcement
until those permissions have actually changed and deny-path tests have passed.

## Verification

`node --test scripts/production-deploy-guard.test.mjs` exercises permitted merged
main releases/manual retries and rejects local runs, feature branches, tags,
stale commits, unmerged PRs, direct pushes, dirty checkouts and lookup failures.
It also runs under `pnpm test:scripts` and the backend check job.

Only read-only queries and isolated fixtures are needed to verify the guard.
Never create a production revision or move traffic merely to test rejection.
