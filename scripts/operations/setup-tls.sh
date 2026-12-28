#!/usr/bin/env bash
# One-time TLS setup for the savi daemon's HTTPS-on-LAN serving.
#
# Why: iOS service workers / PWA install require a secure context, so the
# phone player needs HTTPS. The cert subject is a STABLE mDNS hostname
# (never a DHCP IP — lease renewal would break TLS and the PWA origin).
# See docs/learning/immersion-loop-design.md → Runtime topology.
#
# Usage: ./scripts/operations/setup-tls.sh [output_dir]
# Then put the printed cert/key paths into the daemon settings
# (macOS: ~/Library/Application Support/<app>/daemon.json → tlsCert/tlsKey),
# and install the mkcert root CA on the iPhone:
#   1. AirDrop/email the file printed by `mkcert -CAROOT`/rootCA.pem
#   2. iPhone: Settings → General → VPN & Device Management → install profile
#   3. THE STEP EVERYONE MISSES: Settings → General → About →
#      Certificate Trust Settings → enable full trust for the root.
set -euo pipefail

OUT_DIR="${1:-$HOME/.savi/tls}"
HOSTNAME_LOCAL="$(hostname -s | tr '[:upper:]' '[:lower:]').local"

if ! command -v mkcert >/dev/null 2>&1; then
  echo "mkcert is not installed. Install it, then re-run:"
  echo "  brew install mkcert"
  exit 1
fi

echo "Installing the mkcert local CA into the system trust store"
echo "(may prompt for your password — this is mkcert, not savi):"
mkcert -install

mkdir -p "$OUT_DIR"
cd "$OUT_DIR"
mkcert "$HOSTNAME_LOCAL" "localhost" "127.0.0.1"

CERT="$OUT_DIR/$(ls -t *.pem | grep -v key | head -1)"
KEY="$OUT_DIR/$(ls -t *-key.pem | head -1)"

echo ""
echo "Done. Daemon settings (daemon.json):"
echo "  \"tlsCert\": \"$CERT\","
echo "  \"tlsKey\":  \"$KEY\""
echo ""
echo "Player origin on the phone: https://$HOSTNAME_LOCAL:4670"
echo "Root CA to install on the iPhone: $(mkcert -CAROOT)/rootCA.pem"
