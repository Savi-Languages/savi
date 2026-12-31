# Working in Savi

Codex, Claude and shell users share [one workspace manager](docs/workspaces.md).
Read-only inspection needs no lease. Before writing, run
`node scripts/workspace.mjs start TASK` from the permanent checkout. Use the
returned folder, branch and ID across follow-ups. Keep one active lease per
chat. Read-only subagents need no lease. Use separate writers only when
concurrent edits need isolation. For an extra checkout in the same chat,
see the documented parallel exceptions and low-disk limits.
Use committed bases for dependent tasks. Never bypass allocation, clone,
switch the primary branch, link caches or disturb another writer's work.
Codex attaches its linked checkout to the chat. If the app already provided
an isolated checkout, report it as unmanaged and stay there.

Follow [the engineering guide](docs/development/engineering.md) and the
[docs index](docs/README.md). Obtain explicit confirmation before API or
database structure changes. Keep private data and recordings local. Never
publish, push, deploy, open a PR or merge into main without authorization.

## Structure rules for every author and subagent

- Read the [structure rules](docs/development/engineering.md#responsibilities-and-readability)
  before editing. Trace callers, find the canonical widget and reuse it.
  Give each file one responsibility and each mutable value one owner.
  Preserve existing design systems, public contracts and platform behavior.
- Run `pnpm review:structure` and `pnpm lint:architecture`. Report structural
  findings and justify retained functions of 100 or more body lines. Review
  functions from 40 lines, nesting beyond three levels and files from 300
  code lines. At 400, check module boundaries explicitly. Avoid extracting
  wrappers, forwarding props or cutting files just to meet a number.
- Keep source files within 500 code lines. If a cohesive file needs an
  [exception](docs/development/engineering.md#reviewed-exceptions), document
  the exact revision and tests. Only an independent writer's PR approval
  can grant it. Never self-approve, grow the cycle baseline, weaken the
  checks or treat a green local run as approval. Report pending exceptions.

## Behavior and evidence

- Identify the failing action, the responsible code and a working example.
  Trace other callers of shared code and preserve platform differences.
- For bugs, reproduce the failure and passing compatibility case before
  editing. Retain both as regression tests. For features, check existing
  behavior first. Use synthetic data and local services. See
  [repair](docs/development/repair.md). Explain any unsafe or missing repro.
- Run `pnpm verify` and relevant feature tests. Inspect visible changes on
  phone and desktop with both themes, long labels, keyboard and reduced
  motion. Use reviewed references. Never bless a failing screenshot.
- Report commands, before and after behavior and verification limits.
  Follow [PR checks](docs/development/ci-cd.md#pr-checks). Review synthetic
  evidence and obtain independent approval for the latest commit. In Codex,
  use savi-premerge for final PR checks, readiness advice and merges.

## Finish

Commit only your own changes. Stop your servers and builds, then run
`node scripts/workspace.mjs finish ID` from the permanent checkout. Add
`--park` for completed independent work that needs no folder. Report cleanup
state. Warn on low disk and preview cleanup before large builds. Leave
uncertain leases alone. Only the manager retires worktrees. Never force
removal, bulk archive routinely, reset, clean or stash another writer's work.
