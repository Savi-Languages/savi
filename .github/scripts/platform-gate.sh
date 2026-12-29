#!/usr/bin/env bash
# Decides whether test.yml's macOS + Windows matrix runs for this event.
#
# Those two legs are the expensive part of CI by a wide margin — a private
# repo is billed 10× for macOS minutes and 2× for Windows — and most changes
# never touch anything that behaves differently across hosts. So they run
# only when one of these holds:
#
#   1. the run was started by hand (workflow_dispatch);
#   2. the PR carries the `platform tests` label (re-run the workflow after
#      adding it — the label is read live, not from the trigger payload);
#   3. the diff touches a platform-sensitive path (the static list below), or
#      a file that contains a platform `cfg` — found by CONTENT, not by name,
#      so a new `#[cfg(windows)]` in a file nobody listed here still counts.
#
# Everything else runs on the ubuntu leg, which also cross-checks the daemon
# for x86_64-pc-windows-gnu so the `cfg(windows)` arms keep compiling.
#
# Usage:  platform-gate.sh <base-rev> <head-rev>
# Env:    GATE_EVENT   push | pull_request | workflow_dispatch
#         GATE_LABELS  current PR labels, one per line (may be empty)
#         GATE_REF, GATE_WINDOWS_ONLY and GATE_MACOS_PROBE select hosts on
#         manual branch runs.
#         The hosts output is a JSON array for the platform matrix.
# Output: `platforms=true|false` and `reason=…` — appended to $GITHUB_OUTPUT
#         when it is set, printed to stdout otherwise (which is how the
#         script is exercised locally: .github/scripts/platform-gate.test.sh).
set -euo pipefail

base="${1:-}"
head="${2:-}"
event="${GATE_EVENT:-}"
labels="${GATE_LABELS:-}"

# Hits by PATH. `case` globs: `*` matches `/` too, so `scripts/*` is recursive.
# Listed here rather than detected: build tooling and the Tauri shell are
# host-dependent by nature even where no `cfg` appears in them — the
# win-arm-toolchain.mjs test that asserted Windows-shaped paths, for one.
is_platform_path() {
  case "$1" in
    crates/savi-daemon/Cargo.toml) return 0 ;;
    crates/savi-daemon/src/tap.rs | crates/savi-daemon/src/tap/*) return 0 ;;
    crates/savi-daemon/examples/*) return 0 ;;
    crates/*/build.rs) return 0 ;;
    apps/desktop/src-tauri/*) return 0 ;;
    scripts/*) return 0 ;;
    .github/workflows/test.yml | .github/scripts/platform-gate.sh) return 0 ;;
  esac
  return 1
}

# Hits by CONTENT: a platform `cfg` on either side of the diff —
# `#[cfg(windows)]`, `#[cfg(not(unix))]`, `#[cfg(target_os = "macos")]`,
# `cfg!(windows)`, `#[cfg_attr(windows, …)]`. Both sides, so REMOVING
# platform-specific code is also a reason to run the platforms that code was
# for.
cfg_re='\bcfg(_attr)?!?\(.*\b'
cfg_re+='(windows|unix|target_os|target_family|target_env)\b'
has_platform_cfg() {
  {
    git show "$base:$1" 2>/dev/null || true
    git show "$head:$1" 2>/dev/null || true
  } \
    | grep -qE "$cfg_re"
}

hosts='["macos-latest","windows-latest"]'
emit() {
  local output
  output="$(printf 'platforms=%s\nreason=%s\nhosts=%s' "$1" "$2" "$hosts")"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf '%s\n' "$output" >> "$GITHUB_OUTPUT"
  fi
  printf '%s\n' "$output"
}

if [ "$event" = "workflow_dispatch" ]; then
  if [[ ${GATE_REF:-} == refs/heads/* && $GATE_REF != refs/heads/main ]]; then
    case ${GATE_MACOS_PROBE:-} in
      macos-15|macos-26)
        hosts="$(printf '["%s"]' "$GATE_MACOS_PROBE")"
        emit true "manual macOS Rust probe on Apple silicon"; exit 0 ;;
      macos-15-intel)
        hosts='["macos-15-intel"]'
        emit true "manual macOS Rust probe on Intel"; exit 0 ;;
    esac
  fi
  if [[ ${GATE_WINDOWS_ONLY:-} == true && ${GATE_REF:-} == refs/heads/* \
    && $GATE_REF != refs/heads/main ]]; then
    hosts='["windows-latest"]'
    emit true "manual branch run with Windows only in the platform matrix"
  else
    emit true "manual run"
  fi
  exit 0
fi

if printf '%s\n' "$labels" | grep -qxF 'platform tests'; then
  emit true "PR is labeled 'platform tests'"
  exit 0
fi

# No base to diff against (first push of a branch, or a rev the checkout does
# not have) — say so and run everything rather than silently skipping.
if [ -z "$base" ] || [ -z "$head" ] \
  || ! git rev-parse -q --verify "$base^{commit}" >/dev/null \
   || ! git rev-parse -q --verify "$head^{commit}" >/dev/null; then
  emit true "no base commit to diff against ('$base'..'$head')"
  exit 0
fi

# Three-dot semantics by hand: what THIS branch changed, not what main did
# since it branched.
merge_base="$(git merge-base "$base" "$head")"
base="$merge_base"
changed="$(git diff --name-only "$base" "$head")"
n_changed=0

while IFS= read -r f; do
  [ -n "$f" ] || continue
  n_changed=$((n_changed + 1))
  if is_platform_path "$f"; then
    emit true "$f is a platform-sensitive path"
    exit 0
  fi
  if has_platform_cfg "$f"; then
    emit true "$f contains a platform cfg"
    exit 0
  fi
done <<< "$changed"

emit false "no platform-sensitive change in $n_changed changed file(s)"
