#!/usr/bin/env bash
# Build the ffmpeg/ffprobe that ship inside the macOS bundle.
#
#   scripts/build-ffmpeg-macos.sh <target-triple> <out-dir>
#
# WHY BUILD RATHER THAN DOWNLOAD. Windows gets prebuilt LGPL binaries from
# BtbN. macOS has no equivalent: every maintained prebuilt checked (evermeet,
# martin-riedl, osxexperts) is configured --enable-gpl, which would put the
# GPL's terms on what Savi distributes and leave one product with two licensing
# stories. Building it ourselves is the only way to get an LGPL macOS ffmpeg,
# and it is not much of an ask — this is ~10 minutes on a CI runner, cached.
#
# WHY NOT --disable-everything. The obvious move is to enable only the handful
# of components condense uses. The failure mode of getting that list wrong is
# the worst kind: it builds, it ships, and then one episode in ten thousand
# hits a demuxer nobody enabled. --disable-autodetect already gives the two
# things that actually matter — no GPL library can be picked up, and the build
# is reproducible regardless of what Homebrew has lying around — while leaving
# every NATIVE codec present. The result is ~25MB rather than ~12MB, which is
# a trade worth making for a binary whose failures are silent.
#
# Everything here is ffmpeg's own LGPL code: --disable-autodetect means no
# third-party libraries are linked at all, so the static build carries no
# relinking obligation from anyone else's LGPL work.

set -euo pipefail

TARGET="${1:?usage: build-ffmpeg-macos.sh <target-triple> <out-dir>}"
OUT_DIR="${2:?usage: build-ffmpeg-macos.sh <target-triple> <out-dir>}"

# Pinned, with the hash of the tarball actually inspected when this was written.
# ffmpeg.org publishes no .sha256 sidecar, so the pin lives here or nowhere.
FFMPEG_VERSION="8.1.2"
FFMPEG_SHA256="464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"

say() { printf 'build-ffmpeg-macos: %s\n' "$1"; }

mkdir -p "$OUT_DIR"
FFMPEG_BIN="$OUT_DIR/ffmpeg-$TARGET"
FFPROBE_BIN="$OUT_DIR/ffprobe-$TARGET"
# `-f`, not `-x`: this script is what sets the mode (install -m 0755), so
# existence is the question being asked. The executable bit is a property of the
# filesystem the CI cache was restored onto, and letting it decide whether to
# rebuild means a ten-minute compile hinging on something unrelated.
if [ -f "$FFMPEG_BIN" ] && [ -f "$FFPROBE_BIN" ]; then
  say "already built for $TARGET"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

say "fetching ffmpeg $FFMPEG_VERSION"
curl -fsSL "$FFMPEG_URL" -o ffmpeg.tar.xz

# Verify before unpacking, not after: an unpacked tarball has already had its
# say about where its files land.
say "verifying checksum"
echo "$FFMPEG_SHA256  ffmpeg.tar.xz" | shasum -a 256 -c - >/dev/null

tar -xf ffmpeg.tar.xz
cd "ffmpeg-$FFMPEG_VERSION"

say "configuring (LGPL, no external libraries)"
./configure \
  --prefix="$work/out" \
  --disable-gpl \
  --disable-nonfree \
  --disable-autodetect \
  --disable-doc \
  --disable-debug \
  --disable-ffplay \
  --enable-static \
  --disable-shared

# A licensing promise is worth checking rather than trusting: configure records
# what it decided, and a build that somehow turned GPL on must not be shipped.
if grep -qE '^CONFIG_GPL=yes|^CONFIG_NONFREE=yes' ffbuild/config.mak; then
  say "REFUSING: configure produced a GPL/nonfree build"
  exit 1
fi

say "building (this is the slow part)"
make -j"$(sysctl -n hw.ncpu)"

install -m 0755 ffmpeg "$FFMPEG_BIN"
install -m 0755 ffprobe "$FFPROBE_BIN"

# Prove the thing that actually matters downstream: the condense pipeline needs
# a native AAC encoder and an mp4 muxer, and a build missing either would only
# reveal it when a user's episode failed to condense.
"$FFMPEG_BIN" -hide_banner -encoders | grep -qE '^ .....D? aac ' \
  || { say "REFUSING: no native aac encoder in this build"; exit 1; }
"$FFMPEG_BIN" -hide_banner -muxers | grep -qE ' mp4 ' \
  || { say "REFUSING: no mp4 muxer in this build"; exit 1; }

say "built $FFMPEG_BIN"
say "built $FFPROBE_BIN"
