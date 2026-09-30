#!/usr/bin/env bash
# Runs the `code` of a reply JSON (from stdin) on the host PicoRuby with the device stubs.
# With --fix, sends an error to /v1/fix and runs the fixed code, up to 2 times.
# Usage: tools/talk.sh sample.wav | tools/run-code.sh [--fix]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
picoruby=${PICORUBY:-$HOME/works/src/github.com/picoruby/picoruby/bin/picoruby}
server=${NUI_SERVER:-http://localhost:8787}
fix=false
[[ ${1:-} == --fix ]] && fix=true

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
reply=$(cat)

for attempt in 0 1 2; do
  printf "%s" "$reply" | jq -r '"speech: " + .speech'
  code=$(printf "%s" "$reply" | jq -r '.code // empty')
  if [[ -z $code ]]; then
    echo "(no code)"
    exit 0
  fi
  printf '%s\n' "$code" > "$tmp/code.rb"
  echo "--- code ---"
  cat "$tmp/code.rb"
  echo "--- run ---"
  if "$picoruby" "$here/stub/device.rb,$tmp/code.rb" 2> "$tmp/err"; then
    exit 0
  fi
  cat "$tmp/err" >&2
  if ! $fix || [[ $attempt == 2 ]]; then
    exit 1
  fi
  echo "--- fix (attempt $((attempt + 1))) ---"
  body=$(jq -n --arg code "$code" --rawfile error "$tmp/err" \
    --arg transcript "$(printf "%s" "$reply" | jq -r .transcript)" \
    '{transcript: $transcript, code: $code, error: $error}')
  reply=$(curl -sS --fail-with-body -X POST "$server/v1/fix" \
    -H 'content-type: application/json' -d "$body")
done
