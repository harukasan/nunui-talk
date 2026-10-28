#!/usr/bin/env bash
# Builds PicoRuby's mrbc, and say-strings (mrbgems/nunui-say-strings), for Workers into
# server/src/vendor/.
# Needs emsdk activated (emcc on PATH) and a PicoRuby checkout.
# Usage: PICORUBY_DIR=~/works/src/github.com/picoruby/picoruby server/wasm/build.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
picoruby=${PICORUBY_DIR:-$HOME/works/src/github.com/picoruby/picoruby}
vendor="$here/../src/vendor"

(cd "$picoruby" && MRUBY_BUILD_DIR="$here/build" CONFIG="$here/mrbc-worker.rb" rake)

mkdir -p "$vendor"
for bin in mrbc say-strings; do
  cp "$here/build/mrbc-worker/bin/$bin.mjs" "$here/build/mrbc-worker/bin/$bin.wasm" "$vendor/"
done
git -C "$picoruby" rev-parse HEAD > "$vendor/PICORUBY_REVISION"
echo "Built from PicoRuby $(cat "$vendor/PICORUBY_REVISION")"
