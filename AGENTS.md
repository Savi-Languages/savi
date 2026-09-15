# Savi agent instructions

Read [CLAUDE.md](CLAUDE.md) for project architecture, development, and testing rules.

## Production deployment boundary

- Production releases must come from a PR merged into `main`, through the
  repository's deployment workflow. An open or draft PR is not sufficient.
- Do not deploy a local checkout, feature branch, cherry-picked combination,
  or unmerged PR to production. Do not use local `gcloud`, the Console, an API,
  another account, or another task to bypass this boundary.
- Approval to implement an endpoint, test it, or "deploy the endpoint" does
  not waive the PR/merge requirement. Failed CI is a blocker to fix in a PR,
  never a reason to deploy directly. The user controls merging.
- Backend previews may only use the PR's existing `backend preview` workflow.
  They must stay at zero production traffic. Never promote a preview to live
  traffic. They share production data and credentials; zero traffic does not
  make migrations or test writes isolated.
- A production rollback or emergency bypass requires an explicit instruction
  naming the exception and the target revision/commit. Before asking, provide
  the concrete source PR, commit, service, traffic change, data/migration
  effects, checks, and rollback target. Ordinary deployment approval is not
  emergency approval.
- Report source pushed, PR merged, revision created, and production traffic
  promoted separately. Never say "nothing merged" while omitting a direct
  production deployment.

See [the deployment policy](docs/production-deployment.md) for enforcement and limits.
