# Working in Savi

Follow [the development guide](CLAUDE.md) and [PR checks](docs/ci-cd.md#pr-checks).
Keep package and storage identifiers compatible across hosts.
Run `pnpm lint:architecture` when changing dependencies and
`pnpm typecheck` for TypeScript. Keep shared code independent of host SDKs.

One permanent checkout owns workspace allocation. Codex, Claude and shell
users share the same local registry. Read-only reviews need no reservation.
Use `git show` or `git diff` for inspection. Create an isolated checkout only
for edits or commands that need a separate working directory.

## Before writing

1. From the permanent checkout run `node scripts/workspace.mjs start TASK`.
   Use a short lowercase task name with hyphens. Use one reservation per
   independent writer. Reuse your own active reservation across follow-ups.
2. Use the returned path and branch exclusively. Record the ID for finish.
   The command uses the clean primary folder when free. Busy, dirty, detached
   or protected branches cause automatic isolation. For explicit parallel
   tasks add `--parallel`. Use `--base REF` for a specific committed base.
   A parallel task does not inherit another writer's uncommitted files.
   Coordinate dependent tasks using commits or wait for the first writer.
3. The user authorizes the tool to create worktrees without confirmation.
   Do not clone again, call raw worktree add, use another writer's folder,
   switch the primary branch, or bypass a failed reservation. Codex must
   attach a newly allocated linked worktree to its chat using its path.
   If the app already allocated an isolated checkout, stay there, report
   it as unmanaged and never claim the primary folder for the same task.

## Soak UI

- Use Soak for new product copy. Keep Savi package and storage identifiers.
- Build shared controls in `packages/ui/src/coast/`. Reuse them from screens.
  Screens own routing, data and side effects. Check the target branch
  for the foundation and `docs/coast-migration.md` before starting.
  If missing, locate the existing work before creating a new component.
- Use `.coast-*` classes and `--coast-*` variables from `coast/tokens.css`.
  Scope light and dark with `data-coast`. Keep the palette in one place.
  Use the shared choice control for mutually exclusive options.
- Preserve visible focus, native controls and the user's motion preference.
  Gate movement with `@media (prefers-reduced-motion: no-preference)`.
  Keep dynamic measurements in markup and visual styles in shared CSS.
- Run `pnpm lint:ui` while editing. It checks Coast CSS and JSX/TSX in
  app and package source, including new files. Run the owning tests and
  [mobile checks](docs/mobile-review-qa.md). Inspect phone and desktop in
  both themes, long labels, keyboard navigation and reduced motion.
  Run `pnpm test:visual` for every shared or host UI change.
  Add a reference for each newly migrated surface from the reviewed
  design. Never accept a failing app capture as the new reference.

## Contrast across all screens

- Follow System, Light and Dark via the shared appearance preference. Resolve
  local Night and shadow roots explicitly. Preserve the navy dark palette.
- Measure rendered foregrounds against their actual backgrounds in both modes.
  Require 7:1 for reading, vocabulary and pronunciation, 5:1 for secondary
  copy, metadata and inactive tabs, 4.5:1 for other text including hints and
  links, and 3:1 for meaningful icons, focus indicators and control states.
- Use semantic roles from `packages/ui/src/coast/tokens.css`. Use
  `--coast-ink` or the study roles for learning content, `--coast-muted`
  for secondary text and hints, and `--coast-link` for actions on surfaces.
  Pair `--coast-accent` fills with `--coast-on-accent`. Keep enabled text
  and its ancestors opaque. Avoid literal text colors and opacity utilities.
- Before merging UI edits, run `pnpm lint:ui`,
  `pnpm --filter @savi/ui exec vitest run src/coast` and `pnpm test:visual`.
  Extend `apps/web/qa/contrast.spec.ts` for new roles, surfaces or regressions.
  Verify screenshots and keyboard focus on phone
  and desktop in both themes, including selected states and placeholders.
  For imagery and gradients, inspect the actual pixels behind the content.
  Fix regressions without lowering thresholds or replacing reviewed images.

## Documentation and comments

- Start at the [docs guide](docs/README.md#which-docs-to-use). Read only
  relevant references. Old plans and QA reports are historical evidence.
  Verify claims against current code. Follow current workspace instructions.
- Run `pnpm lint:hygiene` before sharing changes. List durable docs with
  their owning module and purpose in [the guide](docs/README.md#the-docs).
  Keep plans, fix logs and one-off QA reports in issues or PRs. Carry
  lasting decisions into the reference and regressions into tests.
- If you're unsure whether a new comment adds value, leave it out.
- Explain a constraint, a tradeoff or a surprising failure in a comment.
  Remove commented-out implementations when editing that logic. Prefer
  clear names over narrating the code. Keep routine fix notes in the PR.
  `pnpm lint:comments` flags standalone commented calls, assignments and
  literal boolean setter narration. Give worked examples a visible label.

## Behavior changes and repairs

- Before changing behavior, name the failing action, the owner of the rule
  and one working example to preserve. Trace a second caller when shared
  code is involved. Say which platform differences must remain. Treat a
  sibling implementation as evidence to check against the target's callers.
- For a bug, run a focused reproduction before editing the implementation.
  Verify it fails for the reported reason and the compatibility example
  passes. Run the same pair on the final edit and keep both as regressions.
  For a new feature, check the existing behavior first and add coverage
  for the requested behavior. Use synthetic data and local services.
- Report the commands, before/after observations and verification limits.
  If the original failure cannot be reproduced safely, record the gap and
  exercise the closest safe behavior. For visible changes, inspect the
  running feature and keep any screenshots or recordings private.
- See [the repair workflow](docs/repair.md) for scoped source lookup and
  a paired Vitest runner. Native and other suites use their normal tools.
  The repo skills `$savi-design` and `$savi-build` are optional.

## Before requesting review

- Run `pnpm lint:architecture` for dependency changes and `pnpm typecheck`
  for TypeScript changes. Follow the [PR checks](docs/ci-cd.md#pr-checks).
- For a PR, fill in the template with a reviewed synthetic video, the
  tested head SHA, scope, commands and compatibility evidence. Recheck
  after new commits and obtain independent approval on the latest head.
  Keep private recordings local. Never push or upload without permission.

## Finish and cleanup

- Check status and test the feature. Commit only your changes on your assigned
  feature branch. Keep pushes, deployments, PR creation and merges into main
  under user control. Never reset, clean or stash another writer's work.
- Use a single lease across follow-ups. Stop servers and builds before running
  `node scripts/workspace.mjs finish ID` from the permanent checkout. Never
  release a different agent's ID. Use the returned cleanup state in handoffs.
  Finish a completed independent branch with `finish ID --park` when its
  commits are saved and no working folder is needed. Keep pending work open
  or finish normally if its checkout still needs to be protected.
- Finish checks for immediate retirement of unchanged reviews and integrated
  branches. Explicitly parked work gets 12 hours. Daily cleanup rechecks
  eligibility. Only the manager may retire worktrees. Keep all branches.
  Never use a bulk archive during routine maintenance.
- If `disk.low` is true, warn once and preview cleanup before large builds.
  Reuse the pnpm store. Never link dependencies across worktrees. Keep
  writable build outputs isolated.
  See [workspace policy](docs/workspaces.md) for recovery and safety checks.
- If a session was interrupted, inspect the lease and establish that the
  writer is done before releasing it. Leave uncertain leases alone.
- Keep server and client migrations, user data, credentials and generated
  recordings private. Follow the project testing and privacy guidance in
  CLAUDE.md. In Codex, use savi-premerge for final PR checks, merge-readiness
  advice and PR merges in Savi-Languages/savi.
