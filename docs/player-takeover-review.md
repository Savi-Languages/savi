# Player takeover review follow-up

## Rebase and release order

The current #46, #47, #48 and #49 heads all contain main at
`1cc5fd3182c8c9c142753f19393f8a390cf4d79d`. The October 5 request to update the
stack is therefore addressed; do not flatten its dependency order or rewrite
these branches merely to repeat that rebase.

The code dependency order remains #46 -> #47 -> #48 -> #49. The previous
0.80.0 reservation now conflicts with #90. #79 reserves 0.81.0, so this stack
reserves 0.82.0: one minor release after 0.81.0, not another independent 0.80.0
release. The global manifests, lockfile and iOS metadata are updated through
`pnpm version:set 0.82.0`.

This is a reservation, not permission to land or release. Before merging this
stack after the newer native/Reading stack, reconcile their overlapping player
changes against the then-current main and rerun integration checks. Coordinate
the ASB global version at that point; no extension behavior is added by #49.
Merge and release 0.81.0 before this 0.82.0 reservation. Do not release a lower
version afterward. If the user chooses a different order, reassign the affected
reservations with `pnpm version:set` before merging and check all open release
PRs for collisions again. The user controls merge order. Nothing here changes
production.

## Why build 82000 rather than 8200

`CURRENT_PROJECT_VERSION` is the iOS build number. The inherited script uses
`major * 1_000_000 + minor * 1_000 + patch`, reserving three decimal places per
component. Thus 0.76.2 maps to 76002 and 0.82.0 maps to 82000. Switching just
this PR to two places would produce 8200, below the existing mobile-shell
builds, and leave two different encodings in the stack.

There is no Apple requirement to use this particular multiplier. Apple's
[CFBundleVersion reference](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleversion)
allows one to three period-separated integers. Keeping our existing scale
preserves its ordering; a future encoding change should be coordinated across
the release tooling rather than hand-editing one Xcode value.

The display version and build number serve different purposes. A unique global
display version also matters to the repository's desktop workflow: an existing
`v<version>` tag causes the release build for that version to be skipped.

## Verification boundary

This follow-up changes release metadata and documents the reviewed policy. It
does not change playback behavior or replace a newer installed Savi app with
this older feature stack. Signed-in preview/takeover and physical-device
acceptance remain requirements when the stacks are integrated for release.
