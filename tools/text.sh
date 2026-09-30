#!/usr/bin/env bash
# Sends text to /v1/text (skipping STT) and prints the JSON reply.
# Usage: tools/text.sh "ブザーで3回ピッて鳴らして"
set -euo pipefail
server=${NUI_SERVER:-http://localhost:8787}
curl -sS --fail-with-body -X POST "$server/v1/text" \
  -H 'content-type: application/json' \
  -d "$(jq -n --arg text "${1:?usage: $0 text}" '{text: $text}')"
echo
