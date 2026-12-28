#!/usr/bin/env bash
# Runs the `code` of a reply JSON (from stdin) on the host PicoRuby with the device stubs.
# With --fix, sends an error with fix of ぬいRPC and runs the fixed code, up to 2 times.
# Usage: tools/text.sh "かぞえて" | tools/run-code.sh [--fix]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
picoruby=${PICORUBY:-$HOME/works/src/github.com/picoruby/picoruby/bin/picoruby}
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
  transcript=$(printf "%s" "$reply" | jq -r .transcript)
  # rpc.mjs prints each frame that comes back; the last one has the result.
  "$here/rpc.mjs" fix "$transcript" "$code" "$(cat "$tmp/err")" > "$tmp/frames"
  reply=$(jq -c 'select(.result).result' "$tmp/frames")
done
