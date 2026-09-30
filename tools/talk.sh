#!/usr/bin/env bash
# Sends a WAV file to /v1/talk in place of the M5Capsule and prints the JSON reply.
# Usage: tools/talk.sh sample.wav
set -euo pipefail
server=${NUI_SERVER:-http://localhost:8787}
curl -sS --fail-with-body -X POST "$server/v1/talk" \
  -H 'content-type: audio/wav' --data-binary "@${1:?usage: $0 file.wav}"
echo
