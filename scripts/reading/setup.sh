#!/bin/sh
# Optional local alignment runtime; never changes Savi capture or account
# settings.
set -eu
reading_library=${1:-"$HOME/savi-library"}
reading_python=${SAVI_READING_BOOTSTRAP_PYTHON:-python3}
reading_root="$reading_library/.reading-tools"
mkdir -p "$reading_root"
chmod 700 "$reading_root"
"$reading_python" -m venv "$reading_root/venv"
"$reading_root/venv/bin/python" -m pip install \
  -r "$(dirname "$0")/requirements.txt"
"$reading_root/venv/bin/python" -c \
  'import stable_whisper; print("Savi reading alignment runtime is ready.")'
