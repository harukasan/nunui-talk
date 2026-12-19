#!/usr/bin/env bash
# Builds PicoRuby's mrbc, and say-strings (mrbgems/nunui-say-strings), for Workers into
# server/src/vendor/.
# Needs emsdk activated (emcc on PATH). Builds from the PicoRuby that the firmware
# uses (the submodule in firmware/R2P2-ESP32, set up by `rake setup` in firmware/),
# so the server compiles the same Ruby as the device. PICORUBY_DIR picks another
# checkout.
# Usage: server/wasm/build.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
picoruby=${PICORUBY_DIR:-$here/../../firmware/R2P2-ESP32/components/picoruby-esp32/picoruby}
vendor="$here/../src/vendor"

if [ ! -f "$picoruby/Rakefile" ]; then
  echo "PicoRuby is not checked out at $picoruby." >&2
  echo "Run \`rake setup\` in firmware/, or set PICORUBY_DIR." >&2
  exit 1
fi

(cd "$picoruby" && MRUBY_BUILD_DIR="$here/build" CONFIG="$here/mrbc-worker.rb" rake)

mkdir -p "$vendor"
for bin in mrbc say-strings; do
  cp "$here/build/mrbc-worker/bin/$bin.mjs" "$here/build/mrbc-worker/bin/$bin.wasm" "$vendor/"
done
git -C "$picoruby" rev-parse HEAD > "$vendor/PICORUBY_REVISION"
echo "Built from PicoRuby $(cat "$vendor/PICORUBY_REVISION")"
