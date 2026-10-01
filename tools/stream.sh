#!/usr/bin/env bash
# Streams the PCM in a 16kHz/16bit/mono WAV file to /v1/talk at real-time speed,
# like the M5Capsule does while recording, and prints the reply and Server-Timing.
# Usage: tools/stream.sh sample.wav
set -euo pipefail
server=${NUI_SERVER:-http://localhost:8787}
tail -c +45 "${1:?usage: $0 file.wav}" |
  curl -sS --fail-with-body -X POST "$server/v1/talk" --limit-rate 32K \
    -H 'Transfer-Encoding: chunked' -H 'content-type: audio/pcm; rate=16000; channels=1' \
    -D >(grep -i '^server-timing' >&2) --data-binary @-
echo
