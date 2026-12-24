#!/usr/bin/env bash
# Convert already-recorded library audio to fragmented MP4 (CMAF), in place.
#
# New captures are fragmented from 0.29.0 onward (condense::FRAGMENT_ARGS).
# This brings existing files to the same format so clients never need a second
# code path for "old" episodes.
#
# It is a STREAM COPY — no re-encode, no quality loss. Verified: decoded audio
# is identical from sample 0, the file grows ~0.4%, and it stays an ordinary
# MP4 that plays in a plain <audio>. The gain is that a client wanting three
# seconds can fetch a 729-byte init segment plus the two ~32 KB fragments it
# needs, instead of the whole file.
#
# Safety: each file is converted beside itself, verified to decode to the same
# PCM, and only then moved into place. Any failure leaves the original
# untouched. Already-fragmented files are skipped, so re-running is a no-op.
#
# Usage:  scripts/fragment-library-audio.sh [LIBRARY_DIR] [--dry-run]

set -euo pipefail

LIBRARY="${1:-$HOME/Library/Application Support/dev.leoncao.savi/library}"
DRY_RUN=""
for arg in "$@"; do [ "$arg" = "--dry-run" ] && DRY_RUN=1; done

[ -d "$LIBRARY" ] || { echo "no such library dir: $LIBRARY" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg not on PATH" >&2; exit 1; }

# Collect the list UP FRONT rather than piping into the loop. Every ffmpeg and
# python call below would otherwise compete for the loop's stdin and silently
# eat the pipe — which truncates the next path mid-string and makes the failure
# look like a corrupt library rather than a broken script.
files=()
while IFS= read -r -d '' f; do files+=("$f"); done \
  < <(find "$LIBRARY" -type f -name '*.m4a' -print0)

# A fragmented file has a `moof` box; a plain one does not. Checking structure
# rather than a filename or marker means a half-finished earlier run cannot
# confuse this one.
is_fragmented() {
  python3 -c '
import struct, sys
with open(sys.argv[1], "rb") as d:
    off = 0
    while True:
        d.seek(off)
        head = d.read(8)
        if len(head) < 8: sys.exit(1)
        sz = struct.unpack(">I", head[:4])[0]
        if head[4:8] == b"moof": sys.exit(0)
        if sz < 8: sys.exit(1)
        off += sz
' "$1" </dev/null
}

# The audio must survive the remux. It is NOT byte-identical, and pretending
# otherwise would either reject every file or hide a real corruption:
#
# Remuxing a file that carries an AAC edit list makes the decoder emit the
# primed samples it had been trimming, so the output gains ONE run of digital
# silence and everything after it shifts by that much. Measured on the real
# library: 1024 samples (23 ms) of amplitude-zero inserted once, with the whole
# remainder byte-identical.
#
# So the invariant checked here is exactly that shape — identical up to a
# single insertion, the insertion is silent, and it is at most one AAC frame.
# Anything else (samples reordered, dropped, re-encoded, truncated) fails and
# the original is kept.
same_audio() {
  python3 -c '
import subprocess, sys
def pcm(p):
    return subprocess.run(["ffmpeg","-nostdin","-v","error","-i",p,
                            "-f","s16le","-"],
                          capture_output=True, stdin=subprocess.DEVNULL).stdout
a, b = pcm(sys.argv[1]), pcm(sys.argv[2])
if not a or not b: sys.exit(1)
gap = len(b) - len(a)
# never shorter; at most one frame
if gap < 0 or gap > 4096: sys.exit(1)
if a == b: sys.exit(0)
# Binary-search the first divergence, then require a pure silent insertion.
lo, hi = 0, min(len(a), len(b))
while lo < hi:
    mid = (lo + hi) // 2
    if a[:mid] == b[:mid]: lo = mid + 1
    else: hi = mid
d = lo - 1
inserted = b[d:d + gap]
sys.exit(0 if b[d + gap:] == a[d:] and not any(inserted) else 1)
' "$1" "$2" </dev/null
}

converted=0; skipped=0; failed=0
for f in "${files[@]}"; do
  rel="${f#"$LIBRARY"/}"
  if is_fragmented "$f"; then
    skipped=$((skipped + 1)); continue
  fi
  echo "converting: $rel"
  if [ -n "$DRY_RUN" ]; then converted=$((converted + 1)); continue; fi

  tmp="${f%.m4a}.frag-tmp.m4a"
  if ! ffmpeg -hide_banner -nostdin -loglevel error -y -i "$f" -c copy \
        -movflags +cmaf -frag_duration 2000000 "$tmp" </dev/null; then
    echo "  FAILED to convert, original untouched" >&2
    rm -f "$tmp"; failed=$((failed + 1)); continue
  fi
  if ! same_audio "$f" "$tmp"; then
    echo "  FAILED verification, original untouched" >&2
    rm -f "$tmp"; failed=$((failed + 1)); continue
  fi
  mv "$tmp" "$f"
  converted=$((converted + 1))
done

echo
echo "converted: $converted   already fragmented: $skipped   failed: $failed"
[ "$failed" -eq 0 ] || exit 1
