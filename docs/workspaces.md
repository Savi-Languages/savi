# Savi development workspaces

Run commands from the permanent Savi checkout. The manager is a Node script
and works before installing dependencies. Each command also has a
`pnpm workspace:<command>` alias. A project can have many local branches.

| Situation | Command or behavior |
| --- | --- |
| Read or review files | Read directly, no lease |
| Start a task | `node scripts/workspace.mjs start reader` |
| Two independent writers | Run start once per writer, concurrently if needed |
| Isolate the first task | `node scripts/workspace.mjs start ui --parallel` |
| Use committed work from a colleague | `node scripts/workspace.mjs start ui --base <commit>` |
| Inspect reservations | `node scripts/workspace.mjs status` |
| Check common clone locations | `node scripts/workspace.mjs audit` |
| Finish normal work | `node scripts/workspace.mjs finish <id>` |
| Preserve an independent branch without waiting for integration | `node scripts/workspace.mjs finish <id> --park` |
| Preview cleanup | `node scripts/workspace.mjs cleanup` |
| Retire eligible worktrees | `node scripts/workspace.mjs cleanup --apply` |
| Extra private checkpoint | `node scripts/workspace.mjs backup` |

## Coordination

Keep one active reservation per chat. Repeating `start` in a Codex or
Claude session returns the same ID, folder, branch and ports, even if
the follow-up has a new name. An explicit base must match the current
checkout commit on reuse. A missing checkout or changed branch needs
inspection. Anonymous shells do not share a chat identity.

Read-only reviewers and subagents need no reservation. Compare commits
with `git diff` or `git show` when possible. Resolve conflicts in the
affected checkout. Give a writing subagent its own lease only when it
needs to edit independently. An extra checkout in one chat requires a
distinct task and one of these reasons.

| Need | Example |
| --- | --- |
| Concurrent edits | `start ui --parallel --reason writer` |
| Run two revisions | `start old --parallel --reason compare --base main` |
| Merge resolution | `start fix --parallel --reason conflict --base main` |

Prefix these examples with `node scripts/workspace.mjs`. Repeating the same
task reuses its reservation. With multiple leases, use the original task or
select the lease with `SAVI_LEASE_ID`. Below 15 GB free, extra same-chat
checkouts are blocked. Reuse and another chat's first lease still work.
Stop builds and finish exceptions as soon as their work is preserved.
Use `--park` for completed independent work. Normal retirement checks
protect unmerged changes, local files and active writers.

The first writer can use the primary development branch in place. Other
writers receive unique branches under work/ and separate directories under
~/.codex/worktrees. A short shared lock protects registry updates. Use the
reported path for all source changes, builds and tests. New leases reserve distinct web,
cloud, browser test, mobile, desktop and hot reload ports. The guarded commands use them
automatically. Set SAVI_QA_PORT for additional suites in the same lease.
A busy port fails instead of attaching to another writer's service.
SAVI_WEB_PORT, SAVI_CLOUD_PORT, SAVI_DESKTOP_PORT, SAVI_MOBILE_PORT and
SAVI_HMR_PORT override defaults.
Use `SAVI_LEASE_ID` to assert an existing lease for guarded commands.
Clear it before requesting a new reservation and set it to the returned
ID before building in that shell. Keep service ports, databases and device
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

### When a workspace is retired

Use one reservation for each writer and reuse it on follow-ups. Prefer
`git show` and `git diff` for reviews that do not require builds. After
stopping your processes, finish your own ID from the primary checkout.
Finish pins the branch tip under `refs/savi/finished/<id>` and checks the
released folder. The daily maintenance run checks again, including work
merged after its owner finished.

| State | What happens |
| --- | --- |
| Active or unmanaged | Always protected |
| Finished at its starting commit | Eligible immediately |
| Finished tip included in primary HEAD, main or cached origin/main | Eligible immediately |
| Independent, explicitly parked branch | Eligible 12 hours after release |
| Other unmerged work | Kept pending integration |
| Changed branch, missing pin, lock or outstanding edits | Kept for review |

The immediate checks use commit ancestry. A squash merge can leave a
different tip. Use `finish ID --park` for a completed branch if you want to
preserve its exact commits without keeping an idle checkout. Use a new
reservation with `--base <branch>` to resume. Branches and pins stay local.
The manager does not fetch, merge or push.

Cleanup checks Git registration, path, branch, pin, index flags, files and
pending operations. Another checkout's cache link into a folder protects
that folder. If an older task linked node_modules to the same package in
a registered checkout, retirement saves the link itself without touching
its target. Unexpected links block cleanup.
A per-ID lock protects removal. Other writers can still
start and finish. Local ignored files such as .env block retirement.
Known generated directories and mobile browser evidence are moved to
`savi-workspaces/saved-builds/<id>` under the common Git directory before
the remaining folder is rechecked. Git removes the tree without force.
If a lock remains after a crash, verify the owner and paths before recovery.

### Exceptional backlog

Only for a user-requested migration, first save the registry, a verified Git
bundle, the branch mapping and a file inventory in private storage. Pass
`--archive-released <saved-leases.json>` to the cleanup preview. This limits
the run to exactly matching released records with the same branch, tip,
base, ID and release time. It allows early retirement of those clean trees
even if the commits are not integrated. For an absent folder it can retire
the old registry entry only when Git no longer has the path or branch in
use and the saved refs still match. Inspect the result before applying
with `cleanup --apply --archive-released <saved-leases.json>`. Never use
this option on a schedule or to release an active job.

### Disk use

The manager reports available bytes and `disk.low` below 15 GB. A warning
does not authorize more deletion. Prefer pnpm's shared content-addressed
store with `pnpm install --frozen-lockfile --prefer-offline`. Keep mutable
dependency links, test output and Vite caches local to each worktree.
Never link an agent's node_modules to another agent's working folder.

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
