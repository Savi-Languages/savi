#!/usr/bin/env bash
# Blackbox tests for platform-gate.sh, against a throwaway git repo built here —
# one commit per scenario — so they do not depend on this repo's history and run
# anywhere in seconds: bash .github/scripts/platform-gate.test.sh
set -euo pipefail

gate="$(cd "$(dirname "$0")" && pwd)/platform-gate.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$work"
git init -q -b main .
git config user.email ci@example.invalid
git config user.name ci
# No signing, no hooks, no templates from the developer's global config.
git config commit.gpgsign false

commit() { git add -A && git commit -q -m "$1" && git rev-parse HEAD; }

mkdir -p docs crates/savi-daemon/src/tap crates/savi-core/src scripts
mkdir -p apps/desktop/src-tauri
echo "# readme" > docs/README.md
echo "pub fn core() {}" > crates/savi-core/src/lib.rs
echo "pub fn plain() {}" > crates/savi-daemon/src/plain.rs
printf '#[cfg(windows)]\npub fn win() {}\n' > crates/savi-daemon/src/cfgd.rs
echo "pub fn hub() {}" > crates/savi-daemon/src/tap/hub.rs
base="$(commit base)"

pass=0; fail=0
expect() { # <name> <expected platforms> <base> <head> [event] [labels]
  local name="$1" want="$2" b="$3" h="$4"
  local out
  out="$(GATE_EVENT="${5:-pull_request}" GATE_LABELS="${6:-}" \
    bash "$gate" "$b" "$h")"
  local got; got="$(printf '%s\n' "$out" | sed -n 's/^platforms=//p')"
  local why; why="$(printf '%s\n' "$out" | sed -n 's/^reason=//p')"
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1)); echo "ok   - $name → $got ($why)"
  else
    fail=$((fail + 1)); echo "FAIL - $name: want $want, got $got ($why)"
  fi
}

# Each scenario is its own branch off base so diffs never bleed into each other.
scenario() { git checkout -q -b "$1" "$base"; }

scenario docs-only
echo "more" >> docs/README.md
expect "docs-only change" false "$base" "$(commit docs)"

scenario core-only
echo "pub fn more() {}" >> crates/savi-core/src/lib.rs
expect "savi-core change with no cfg" false "$base" "$(commit core)"

scenario tap-path
echo "pub fn more() {}" >> crates/savi-daemon/src/tap/hub.rs
expect "tap/ path" true "$base" "$(commit tap)"

scenario scripts-path
echo "console.log(1)" > scripts/x.mjs
expect "scripts/ path" true "$base" "$(commit scripts)"

scenario tauri-path
echo "{}" > apps/desktop/src-tauri/tauri.conf.json
expect "src-tauri path" true "$base" "$(commit tauri)"

scenario build-rs
echo "fn main() {}" > crates/savi-core/build.rs
expect "a crate build.rs" true "$base" "$(commit buildrs)"

scenario cfg-edit
echo "pub fn more() {}" >> crates/savi-daemon/src/cfgd.rs
expect "edit to a file holding a platform cfg" true "$base" "$(commit cfgedit)"

scenario cfg-added
printf 'pub fn plain() {}\n#[cfg(target_os = "macos")]\npub fn mac() {}\n' \
  > crates/savi-daemon/src/plain.rs
expect "new cfg in a previously plain file" true "$base" "$(commit cfgadd)"

scenario cfg-macro
printf 'pub fn plain() { if cfg!(unix) {} }\n' > crates/savi-daemon/src/plain.rs
expect "cfg!(unix) macro form" true "$base" "$(commit cfgmacro)"

scenario cfg-removed
echo "pub fn win() {}" > crates/savi-daemon/src/cfgd.rs
expect "cfg removed from a file" true "$base" "$(commit cfgrm)"

scenario cfg-deleted-file
git rm -q crates/savi-daemon/src/cfgd.rs
expect "file holding a cfg deleted" true "$base" "$(commit cfgdel)"

scenario unrelated-cfg-word
echo "// the windows of the house" >> crates/savi-daemon/src/plain.rs
expect "the word 'windows' outside a cfg" false "$base" "$(commit word)"

# Three-dot: main moved onto a platform path AFTER this branch forked; the
# branch itself only touched docs, and must not pay for main's change.
scenario main-moved
echo "more" >> docs/README.md
head_docs="$(commit docs)"
git checkout -q main
echo "pub fn on_main() {}" >> crates/savi-daemon/src/tap/hub.rs
main_tip="$(commit main-tap)"
expect "main touched tap/ after fork, branch did not" false \
  "$main_tip" "$head_docs"

expect "empty push" false "$main_tip" "$main_tip" push
expect "workflow_dispatch" true "$base" "$head_docs" workflow_dispatch
both='["macos-latest","windows-latest"]'
expect_hosts() {
  local event="$1" ref="$2" windows="$3" want="$4"
  local output="$work/hosts.txt"
  : > "$output"
  GATE_EVENT="$event" GATE_REF="$ref" GATE_WINDOWS_ONLY="$windows" \
    GATE_MACOS_PROBE="${5:-}" \
    GITHUB_OUTPUT="$output" bash "$gate" "$base" "$main_tip" > /dev/null
  if grep -Fxq "hosts=$want" "$output" \
    && grep -Fxq platforms=true "$output"; then
    pass=$((pass + 1)); echo "ok   - $event $ref hosts $want"
  else
    fail=$((fail + 1)); echo "FAIL - $event $ref expected $want"
  fi
}
expect_hosts workflow_dispatch refs/heads/topic true '["windows-latest"]'
expect_hosts workflow_dispatch refs/heads/topic false "$both"
expect_hosts workflow_dispatch refs/heads/topic "" "$both"
expect_hosts workflow_dispatch refs/heads/main true "$both"
expect_hosts workflow_dispatch refs/tags/v1 true "$both"
expect_hosts push refs/heads/main true "$both"
expect_hosts workflow_dispatch refs/heads/topic false '["macos-15"]' macos-15
expect_hosts workflow_dispatch refs/heads/topic false '["macos-26"]' macos-26
expect_hosts workflow_dispatch refs/heads/topic false '["macos-15-intel"]' \
  macos-15-intel
expect_hosts workflow_dispatch refs/heads/main false "$both" macos-15-intel
expect_hosts workflow_dispatch refs/tags/v1 false "$both" macos-15-intel
expect_hosts workflow_dispatch refs/heads/topic false "$both" arbitrary-label
expect_hosts push refs/heads/main false "$both" macos-15-intel
expect "label 'platform tests'" true "$base" "$head_docs" pull_request \
  $'other\nplatform tests'
expect "an unrelated label" false "$base" "$head_docs" pull_request \
  $'backend preview'
expect "missing base rev" true "" "$head_docs"
expect "unknown base rev (all zeros)" true \
  0000000000000000000000000000000000000000 "$head_docs" push

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
