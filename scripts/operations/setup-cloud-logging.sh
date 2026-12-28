#!/usr/bin/env bash
# Cloud Logging retention split for savi-cloud.
#
#   WARNING and above → a 60-day bucket
#   NOTICE and below  → the 30-day _Default bucket
#
# Retention in Cloud Logging is a property of a BUCKET, not of a severity, so
# "keep warnings longer" is really "route warnings somewhere else". Three
# pieces, all idempotent — safe to re-run:
#
#   1. a log bucket `savi-warnings` with 60-day retention
#   2. a sink routing severity>=WARNING into it
#   3. an EXCLUSION on that severity in the _Default sink, so the same entry is
#      not stored (and billed) twice
#
# Step 3 is the one that is easy to forget and the one that costs money: a log
# entry matches every sink it qualifies for, so without the exclusion every
# warning lives in both buckets for their respective retentions.
#
# Requires: gcloud, authenticated, with Logs Configuration Writer on the
# project. Usage:  scripts/operations/setup-cloud-logging.sh [PROJECT_ID]
set -euo pipefail

project="${1:-$(gcloud config get-value project 2>/dev/null)}"
if [[ -z "$project" || "$project" == "(unset)" ]]; then
  echo "usage: $0 PROJECT_ID   (or: gcloud config set project ...)" >&2
  exit 1
fi

# Keep these two in lockstep: the sink stores what the exclusion drops. If they
# ever disagree, warnings are either stored twice or not at all.
readonly LONG_FILTER='severity>=WARNING'
readonly BUCKET=savi-warnings
readonly LOCATION=global
readonly SINK=savi-warnings-sink
readonly LONG_DAYS=60
readonly DEFAULT_DAYS=30
# The backslash-continuation keeps this under 80: inside double quotes
# the shell drops the newline and keeps the next line's leading space,
# which is the single space this sentence needs there.
readonly BUCKET_DESC="savi-cloud WARNING and above (see\
 scripts/operations/setup-cloud-logging.sh)"

echo "project: $project"

# ── 1. the 60-day bucket ──────────────────────────────────────────────────
if gcloud logging buckets describe "$BUCKET" --location="$LOCATION" \
     --project="$project" >/dev/null 2>&1; then
  echo "[1/4] bucket $BUCKET exists — setting retention to ${LONG_DAYS}d"
  gcloud logging buckets update "$BUCKET" --location="$LOCATION" \
    --retention-days="$LONG_DAYS" --project="$project"
else
  echo "[1/4] creating bucket $BUCKET (${LONG_DAYS}d)"
  gcloud logging buckets create "$BUCKET" --location="$LOCATION" \
    --retention-days="$LONG_DAYS" \
    --description="$BUCKET_DESC" \
    --project="$project"
fi

# ── 2. _Default keeps its 30 days ─────────────────────────────────────────
echo "[2/4] _Default retention → ${DEFAULT_DAYS}d"
gcloud logging buckets update _Default --location="$LOCATION" \
  --retention-days="$DEFAULT_DAYS" --project="$project"

# ── 3. route WARNING+ into the long bucket ────────────────────────────────
destination="logging.googleapis.com/projects/$project"
destination+="/locations/$LOCATION/buckets/$BUCKET"
if gcloud logging sinks describe "$SINK" --project="$project" \
  >/dev/null 2>&1; then
  echo "[3/4] sink $SINK exists — updating filter"
  gcloud logging sinks update "$SINK" "$destination" \
    --log-filter="$LONG_FILTER" --project="$project"
else
  echo "[3/4] creating sink $SINK"
  gcloud logging sinks create "$SINK" "$destination" \
    --log-filter="$LONG_FILTER" --project="$project"
fi

# ── 4. stop _Default storing the same entries ─────────────────────────────
# Without this every warning is stored twice — 30 days in _Default AND 60 in
# the new bucket — and billed for both.
echo "[4/4] excluding $LONG_FILTER from _Default"
if gcloud logging sinks describe _Default --project="$project" \
     --format='value(exclusions.name)' 2>/dev/null \
     | grep -q 'savi-warnings-elsewhere'; then
  gcloud logging sinks update _Default --project="$project" \
    --update-exclusion="name=savi-warnings-elsewhere,filter=$LONG_FILTER"
else
  gcloud logging sinks update _Default --project="$project" \
    --add-exclusion="name=savi-warnings-elsewhere,filter=$LONG_FILTER"
fi

cat <<EOF

Done.

  severity >= WARNING   -> $BUCKET   (${LONG_DAYS}d)
  severity <  WARNING   -> _Default  (${DEFAULT_DAYS}d)

Verify with a query in Logs Explorer:
  gcloud logging read 'severity>=WARNING' --project=$project --limit=5

NOTE: this splits by severity, which only works because savi-cloud emits
structured JSON with a "severity" field (crates/savi-cloud/src/logging.rs).
A plain-text line arrives as DEFAULT and would land in _Default regardless.
EOF
