#!/usr/bin/env bash
# One-command local dev stack:
#   `scripts/dev-local.sh web|desktop [--db] [--no-sw] [--log <level>]`
# (via `pnpm dev:local:web` / `pnpm dev:local:desktop`; pass flags through).
#
# `--cloud-url=<url>` skips the local cloud and wires the app to that one. It
# is how `pnpm dev:remote:*` (scripts/dev-remote.mjs) gets the same app startup
# against the dev cloud, and it requires --db because that cloud uses real data.
#
# The service worker is ON BY DEFAULT for web (0.45.4): it is how production
# serves audio (the /drive-audio range proxy), and an SW-less session runs a
# DIFFERENT audio path than the one that ships — a malformed-206 bug
# (v0.44.14) and the CORS-hidden Content-Range clip bug (0.45.4) both lived
# exactly in that gap. `--no-sw` opts out, which is also how to exercise the
# drive-blob branch (the desktop's path) in a browser. `--sw` is still
# accepted and now redundant for web; desktop never gets a worker either way
# (the Tauri webview plays Drive audio via the blob path).
#
# `--log` sets the spawned cloud's severity floor (SAVI_LOG). It defaults to
# WARNING here — a dev terminal wants what broke, not a line per request —
# where the same binary defaults to INFO on Cloud Run.
#
# Ensures a LOCAL savi-cloud is serving on :8080, then starts the chosen app
# wired to it:
#   - a cloud already listening there is REUSED as-is (and left running
#     afterwards) — the --db flag can't change an already-running cloud;
#   - otherwise one is spawned and stopped again when the app exits:
#       default → in-memory store (fresh data each run, prod untouched), REAL
#                 JWT verification via the project's public JWKS (derived from
#                 apps/.env's VITE_SUPABASE_URL). AI provider keys are loaded
#                 from crates/savi-cloud/.env if present, so /v2/ai works
#                 (SV-16);
#       --db    → the REAL Supabase Postgres: loads crates/savi-cloud/.env
#                 (DATABASE_URL + SUPABASE_JWKS_URL + AI keys) and builds with
#                 --features postgres. Writes hit production data — beware.
#   - web  → Vite's /v2 dev proxy targets it (same-origin, like prod);
#     desktop → VITE_SAVI_API_URL (webview) + SAVI_CLOUD_URL (the embedded
#               daemon's AI-proxy target, SV-16) both point at the local cloud.
set -euo pipefail
cd "$(dirname "$0")/.."

app=""
use_db=0
# ""=auto (web: on, desktop: off) — the worker is production's audio path, so
# a plain `dev:local:web` runs it; --no-sw opts out, --sw forces (redundant).
use_sw=""
# The cloud's own log floor for this run. WARNING keeps a dev terminal to the
# things that are actually wrong — a full fold, a failed save — instead of a
# line per request competing with Vite's output. `--log <level>` when you want
# the detail back; the cloud defaults to INFO when it runs on Cloud Run.
log_level="${SAVI_LOG:-warning}"
want_log=0
remote_cloud=""
# One message, three callers: a bad flag, a bare `--log`, and no app at all.
usage() {
  echo "usage: $0 web|desktop [--db] [--no-sw]" \
    "[--log debug|info|notice|warning|error]" >&2
  exit 1
}

for arg in "$@"; do
  if [[ "$want_log" == 1 ]]; then
    log_level="$arg"
    want_log=0
    continue
  fi
  case "$arg" in
    web|desktop) app="$arg" ;;
    --db) use_db=1 ;;
    --sw) use_sw=1 ;;
    --no-sw) use_sw=0 ;;
    --log) want_log=1 ;;
    --log=*) log_level="${arg#--log=}" ;;
    --cloud-url=*) remote_cloud="${arg#--cloud-url=}" ;;
    *)
      usage
      ;;
  esac
done
if [[ "$want_log" == 1 ]]; then
  usage
fi
case "$log_level" in
  debug|info|notice|warning|warn|error) ;;
  *)
    echo "[dev-local] unknown --log level '$log_level'" \
      "(debug|info|notice|warning|error)" >&2
    exit 1
    ;;
esac
export SAVI_LOG="$log_level"

# Analytics follow --db, not the backend's address.
#
# `--db` is the run that touches the REAL Supabase data, so its events describe
# real study sessions and are worth having. Every other dev run is someone
# poking at half-built things against a throwaway in-memory store, and its
# events would land in the same funnels as the real ones.
#
# `dev:prod:*` deliberately does NOT report, even though it talks to the
# deployed cloud: it is the casual "does this work against prod" run, and its
# events are indistinguishable from genuine production usage — which is exactly
# the data they would corrupt.
if [[ "$use_db" == 1 ]]; then
  export VITE_POSTHOG_ENABLE_IN_DEV=1
fi
if [[ -z "$app" ]]; then
  usage
fi
if [[ -n "$remote_cloud" && "$use_db" != 1 ]]; then
  echo "[dev-local] --cloud-url needs --db: that cloud uses real data" >&2
  exit 1
fi

# Resolve the service-worker default now that the app is known: web mirrors
# production (worker on), desktop has no worker to mirror.
if [[ -z "$use_sw" ]]; then
  if [[ "$app" == "web" ]]; then use_sw=1; else use_sw=0; fi
fi

port="${SAVI_CLOUD_PORT:-8080}"
cloud_url="${remote_cloud:-http://localhost:$port}"
cloud_pid=""

sw_public="apps/web/public/sw.js"

# Kill a process and its children. `cargo run` is a parent: killing it alone
# leaves the savi-cloud binary holding :8080, and the next run "reuses" a cloud
# that is no longer anybody's.
#
# Two spellings because Git Bash — how this script runs on Windows — has no
# procps, so no `pkill`. `taskkill /T` is Windows' own tree kill.
kill_tree() {
  local pid="$1"
  if command -v pkill >/dev/null 2>&1; then
    pkill -P "$pid" 2>/dev/null || true
  elif command -v taskkill >/dev/null 2>&1; then
    taskkill //T //F //PID "$pid" >/dev/null 2>&1 || true
  fi
  kill "$pid" 2>/dev/null || true
}

cleanup() {
  if [[ -n "$cloud_pid" ]]; then
    echo "[dev-local] stopping the cloud we started (pid $cloud_pid)"
    kill_tree "$cloud_pid"
  fi
  # Never leave the dev worker on disk: a later run WITHOUT --sw would still
  # serve it at /sw.js. (The browser-side registration is dropped by main.tsx,
  # which unregisters any worker when the flag is off.)
  rm -f "$sw_public"
}
trap cleanup EXIT

if [[ "$use_sw" == 1 ]]; then
  if [[ "$app" != "web" ]]; then
    echo "[dev-local] note: --sw ignored for desktop — the Tauri webview has no"
    echo "[dev-local]   service worker; it plays Drive audio via the blob path."
    use_sw=0
  else
    # Build the worker into public/, which Vite's dev server serves at /sw.js.
    # Without this the drive-sw streaming path (the /drive-audio range proxy) is
    # unreachable locally and only ever runs in production.
    echo "[dev-local] building the service worker → $sw_public" \
      "(default; --no-sw to disable)"
    SW_OUT_DIR=public pnpm --filter @savi/web exec vite build \
      --config vite.sw.config.ts >/dev/null
    export VITE_SAVI_DEV_SW=1
    echo "[dev-local] service worker ON: /drive-audio range proxy" \
      "+ episode cache are live."
    echo "[dev-local]   First page load after registration may need" \
      "one reload before"
    echo "[dev-local]   the worker controls the page. DevTools → Application →"
    echo "[dev-local]   Service Workers if a stale one misbehaves."
  fi
elif [[ "$app" == "web" ]]; then
  echo "[dev-local] service worker OFF (--no-sw): audio runs the" \
    "drive-blob path,"
  echo "[dev-local]   NOT production's /drive-audio range proxy."
fi

# Checked first and unprobed: a remote cloud may be mid cold start, and a slow
# answer must not read as "nothing there, spawn a local one".
if [[ -n "$remote_cloud" ]]; then
  echo "[dev-local] using the remote cloud at $cloud_url —" \
    "REAL Supabase database (writes are LIVE)"
elif curl -fsS --max-time 1 "$cloud_url/v2/health" >/dev/null 2>&1; then
  echo "[dev-local] reusing the cloud already serving at $cloud_url"
  if [[ "$use_db" == 1 ]]; then
    echo "[dev-local] note: --db ignored — can't change an" \
      "already-running cloud"
  fi
  # /v2/health is a bare liveness probe, so "reuse" would happily attach to a
  # cloud left running from another session — or another WORKTREE — and never
  # rebuild it. That has cost real debugging time (an SV-30 upload 500 that was
  # only a stale binary), so compare what it is running against this checkout.
  # A warning, not a kill: the process isn't ours, and it may be deliberate.
  running_sha="$(curl -fsS --max-time 2 "$cloud_url/v2/info" 2>/dev/null |
    sed -n 's/.*"gitSha":"\([^"]*\)".*/\1/p')"
  head_sha="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
  if [[ -n "$running_sha" && "$running_sha" != "$head_sha"* ]]; then
    echo "[dev-local] ⚠ that cloud is running $running_sha but this" \
      "checkout is at $head_sha."
    echo "[dev-local]   It will NOT pick up your local changes. To rebuild:"
    echo "[dev-local]     kill the process on port $port, then" \
      "re-run this command"
    if command -v lsof >/dev/null 2>&1; then
      echo "[dev-local]   (find it with: lsof -ti tcp:$port)"
    else
      echo "[dev-local]   (find it with: netstat -ano | findstr :$port)"
    fi
  elif [[ "$running_sha" == *-dirty ]]; then
    echo "[dev-local] note: that cloud was built from uncommitted" \
      "changes ($running_sha);"
    echo "[dev-local]   restart it if you have edited code since."
  fi
elif [[ "$use_db" == 1 ]]; then
  if [[ ! -f crates/savi-cloud/.env ]]; then
    echo "[dev-local] --db needs crates/savi-cloud/.env" \
      "(DATABASE_URL, SUPABASE_JWKS_URL)" >&2
    exit 1
  fi
  echo "[dev-local] starting a local cloud at $cloud_url —" \
    "REAL Supabase database (writes are LIVE)"
  (
    set -a
    # shellcheck disable=SC1091
    . ./crates/savi-cloud/.env
    set +a
    exec cargo run -p savi-cloud --features postgres
  ) &
  cloud_pid=$!
else
  # The environment wins, so a checkout without the gitignored apps/.env (CI)
  # can still start a cloud.
  supabase_url="${VITE_SUPABASE_URL:-}"
  if [[ -z "$supabase_url" ]]; then
    supabase_url="$(grep -E '^VITE_SUPABASE_URL=' apps/.env 2>/dev/null \
      | cut -d= -f2- || true)"
  fi
  if [[ -z "$supabase_url" ]]; then
    echo "[dev-local] VITE_SUPABASE_URL not found in apps/.env —" \
      "see apps/.env.example" >&2
    exit 1
  fi
  echo "[dev-local] starting a local cloud at $cloud_url" \
    "(in-memory store, real logins)"
  (
    # SV-16: load AI provider keys (OPENROUTER_API_KEY, DEEPL_API_KEYS, …) from
    # the cloud env if present, so /v2/ai works locally. The derived JWKS and
    # the chosen port below win over whatever the file sets.
    set -a
    [[ -f crates/savi-cloud/.env ]] && . ./crates/savi-cloud/.env
    export SUPABASE_JWKS_URL="$supabase_url/auth/v1/.well-known/jwks.json"
    export PORT="$port"
    set +a
    exec cargo run -p savi-cloud
  ) &
  cloud_pid=$!
fi

if [[ -n "$cloud_pid" ]]; then
  echo "[dev-local] waiting for $cloud_url/v2/health" \
    "(first run may compile for a few minutes)…"
  until curl -fsS --max-time 1 "$cloud_url/v2/health" >/dev/null 2>&1; do
    if ! kill -0 "$cloud_pid" 2>/dev/null; then
      echo "[dev-local] the cloud exited before serving — see the" \
        "build output above" >&2
      cloud_pid=""
      exit 1
    fi
    sleep 1
  done
  echo "[dev-local] cloud is up"
fi

if [[ "$app" == "web" ]]; then
  SAVI_CLOUD_PROXY="$cloud_url" pnpm --filter @savi/web dev
else
  # VITE_SAVI_API_URL → the webview's cloud base; SAVI_CLOUD_URL → the embedded
  # daemon's AI-proxy target (SV-16), so segment/explain/mine relay to the LOCAL
  # cloud instead of the prod default.
  VITE_SAVI_API_URL="$cloud_url" SAVI_CLOUD_URL="$cloud_url" \
    pnpm --filter @savi/desktop tauri dev
fi
