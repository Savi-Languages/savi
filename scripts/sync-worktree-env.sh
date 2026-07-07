#!/usr/bin/env bash
# sync-worktree-env.sh — copy the gitignored env files from the MAIN worktree
# into a side worktree.
#
# `git worktree add` only carries TRACKED files, so the .env / .env.local files
# you keep in the main checkout (crates/savi-cloud/.env, apps/.env,
# apps/desktop/.env.local, …) are missing in a fresh worktree. This mirrors
# them across, preserving relative paths — and preserving symlinks verbatim
# (apps/{desktop,web}/.env are `../.env` aliases of apps/.env). Re-run whenever
# the main worktree's env files change.
#
# Usage (from any worktree):
#   pnpm sync-env             # → the current worktree
#   pnpm sync-env <dest>      # → the <dest> worktree
#   pnpm sync-env -n          # dry run (show, don't write)
# (or run scripts/sync-worktree-env.sh directly with the same args.)
set -euo pipefail

dry_run=0
dest=""
for arg in "$@"; do
  case "$arg" in
    -n | --dry-run) dry_run=1 ;;
    -h | --help)
      sed -n '2,/^set /{ /^set /d; s/^# \{0,1\}//p; }' "$0"
      exit 0
      ;;
    -*)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
    *) dest="$arg" ;;
  esac
done

# The main worktree is the FIRST entry of `git worktree list` (git always lists
# it before the linked worktrees).
main="$(git worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
dest="${dest:-$(git rev-parse --show-toplevel)}"
dest="$(cd "$dest" && pwd)"

if [[ "$main" == "$dest" ]]; then
  echo "refusing to sync the main worktree into itself: $main" >&2
  exit 1
fi

echo "source (main): $main"
echo "dest:          $dest"

# Gitignored files whose final path component begins with ".env" (.env,
# .env.local, .env.<anything>), minus vendored trees and *.example templates.
files=()
while IFS= read -r rel; do
  [[ -n "$rel" ]] && files+=("$rel")
done < <(
  git -C "$main" ls-files --others --ignored --exclude-standard |
    grep -E '(^|/)\.env([^/]*)$' |
    grep -vE '(^|/)(node_modules|target|dist|\.git)/' |
    grep -vE '\.example$'
)

if [[ ${#files[@]} -eq 0 ]]; then
  echo "no gitignored env files found in the main worktree."
  exit 0
fi

count=0
for rel in "${files[@]}"; do
  src="$main/$rel"
  [[ -e "$src" || -L "$src" ]] || continue
  if [[ "$dry_run" == 1 ]]; then
    if [[ -L "$src" ]]; then
      echo "would link  $rel -> $(readlink "$src")"
    else
      echo "would copy  $rel"
    fi
  else
    mkdir -p "$dest/$(dirname "$rel")"
    if [[ -L "$src" ]]; then
      # Recreate the symlink verbatim — its relative target resolves the same
      # way in the dest once apps/.env is copied alongside it.
      ln -sfn "$(readlink "$src")" "$dest/$rel"
      echo "linked      $rel -> $(readlink "$src")"
    else
      cp "$src" "$dest/$rel"
      echo "copied      $rel"
    fi
  fi
  count=$((count + 1))
done

if [[ "$dry_run" == 1 ]]; then
  echo "would sync $count file(s)."
else
  echo "synced $count file(s)."
fi
