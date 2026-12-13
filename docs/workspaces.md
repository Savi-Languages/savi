# Savi development workspaces

Run commands from the permanent Savi checkout. The manager is a Node script
and works before installing dependencies. Each command also has a
`pnpm workspace:<command>` alias. A project can have many local branches.

| Situation | Command or behavior |
| --- | --- |
| Read or review files | Read directly, no lease |
| Start a task | `node scripts/workspace.mjs start reader` |
| Two independent writers | Run start once per writer, concurrently if needed |
| Always isolate | `node scripts/workspace.mjs start review --parallel` |
| Use committed work from a colleague | `node scripts/workspace.mjs start ui --base <commit>` |
| Inspect reservations | `node scripts/workspace.mjs status` |
| Check common clone locations | `node scripts/workspace.mjs audit` |
| Finish normal work | `node scripts/workspace.mjs finish <id>` |
| Preserve an independent branch without waiting for integration | `node scripts/workspace.mjs finish <id> --park` |
| Preview cleanup | `node scripts/workspace.mjs cleanup` |
| Retire eligible worktrees | `node scripts/workspace.mjs cleanup --apply` |
| Extra private checkpoint | `node scripts/workspace.mjs backup` |

## Coordination

The first writer can use the primary development branch in place. Other
writers receive unique branches under work/ and separate directories under
~/.codex/worktrees. A shared lock serializes allocation and cleanup. Use the
reported path for all source changes, builds and tests. Choose a separate
SAVI_QA_PORT for each browser suite. Keep service ports, databases and device
deployments separate. Do not run two deployments against one connected phone.

A task starts from a commit. If another task needs a change in progress,
agree on a commit before starting the dependent task. Reconcile branches
one at a time with the primary writer. Separate worktrees prevent overwrites
during editing. Two branches can still conflict at integration time.

## Retirement and recovery

Lease records live under the common Git directory in savi-workspaces.
Never delete a registry to clear a conflict. After a crash, verify that no
writer still owns a lease and recover any outstanding files before finishing.
An interrupted registry update may leave an empty updating directory. Only
remove that empty lock after verifying no manager command is still running.

A finished branch tip is pinned locally under refs/savi/finished/. After
seven days, cleanup requires an unchanged tip included in the primary HEAD
or an explicit park decision. Locked, moved, busy, modified and unregistered
trees are skipped. Ignored local files such as .env also block retirement.
Known dependency directories and Cargo target are moved to saved-builds in
the registry directory. The manager removes the clean tree through Git,
without force. A cross-volume move or other failure leaves work for review.
Branches remain accessible. To resume a parked branch, start a new task
with --base and its branch name.

The manager coordinates participating writers. Shells and other programs
can bypass it. Audit reports extra checkouts under ~/source, ~/Documents/Codex
and ~/.codex/worktrees. It never deletes independent clones. Keep local
credentials out of Git and avoid blindly copying .env or user databases.

A backup creates a verified repository bundle and per-worktree staged and
unstaged patches plus untracked regular files in ~/Savi-Recovery. Run it
when writers are idle. It excludes ignored files, Git settings and reflogs.
Preserve these separately before any migration. Keep recovery data private.
Recover each recorded commit in a scratch repository, apply index.patch
with git apply --index, then files.patch with git apply, skipping empty
patches. Restore untracked files only after checking paths for collisions.

Run `node --test scripts/workspace.test.mjs` to exercise the workflow
in a disposable repository with an isolated home directory.
