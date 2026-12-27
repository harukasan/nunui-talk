#!/usr/bin/env bash
# Builds PicoRuby's mrbc, say-strings (mrbgems/nunui-say-strings), and picoruby with
# the mruby VM for the simulator (sim-worker.rb), for Workers into server/src/vendor/.
# Builds from the PicoRuby that the firmware uses (the submodule in
# vendor/R2P2-ESP32, set up by `rake setup`), so the server compiles the same Ruby
# as the device. PICORUBY_DIR picks another checkout of it.
#
# wrangler runs this before `wrangler deploy` and `wrangler dev` (build.command in
# wrangler.jsonc), and `pnpm test` runs it before the tests. It does nothing when
# the inputs are the same as at the last build, so only the first build and a
# change of PicoRuby or of the files here take time. Building needs emsdk: emcc on
# PATH, or mise with emsdk@$EMSDK_VERSION installed (see server/README.md).
# Usage: server/wasm/build.sh
set -euo pipefail
EMSDK_VERSION=6.0.13
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
picoruby=${PICORUBY_DIR:-$root/vendor/R2P2-ESP32/components/picoruby-esp32/picoruby}
vendor="$here/../src/vendor"
outputs="mrbc.mjs mrbc.wasm say-strings.mjs say-strings.wasm picoruby.mjs picoruby.wasm PICORUBY_REVISION"
stamp="$here/build/inputs.sha256"

if [ ! -f "$picoruby/Rakefile" ]; then
  echo "PicoRuby is not checked out at $picoruby." >&2
  echo "Run \`rake setup\` at the root of the repository, or set PICORUBY_DIR." >&2
  exit 1
fi

# The PicoRuby that this checkout of the repository records: the commit of
# vendor/R2P2-ESP32 in the index, then the commit of PicoRuby in that commit of
# R2P2-ESP32. The checked-out PicoRuby must be the same, or the server would
# compile with another PicoRuby than the firmware has.
revision=$(git -C "$picoruby" rev-parse HEAD)
if r2p2=$(git -C "$root" rev-parse --verify --quiet ":vendor/R2P2-ESP32") &&
   expected=$(git -C "$picoruby/../../.." rev-parse --verify --quiet "$r2p2:components/picoruby-esp32/picoruby"); then
  if [ "$revision" != "$expected" ]; then
    echo "PicoRuby at $picoruby is $revision, but this checkout records $expected." >&2
    echo "Run \`rake update\` at the root of the repository." >&2
    exit 1
  fi
else
  echo "Cannot find the PicoRuby commit that this checkout records. Run \`rake update\` at the root of the repository." >&2
  exit 1
fi

sha256() {
  if command -v sha256sum > /dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1
}

# Everything the outputs are built from: PicoRuby's commit and local changes
# (the patches that `rake setup` applies), and the build files here.
inputs=$(
  {
    echo "emsdk $EMSDK_VERSION"
    echo "$revision"
    git -C "$picoruby" submodule status --recursive
    git -C "$picoruby" diff HEAD --ignore-submodules
    cd "$here" && find build.sh mrbc-worker.rb sim-worker.rb mrbgems -type f | LC_ALL=C sort | while read -r f; do
      echo "$f"
      cat "$f"
    done
  } | sha256
)

built=1
for f in $outputs; do
  [ -f "$vendor/$f" ] || built=0
done
if [ "$built" = 1 ] && [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$inputs" ]; then
  echo "PicoRuby Wasm is up to date (PicoRuby $revision)"
  exit 0
fi

# Runs emcc rather than looking for it: a mise shim named emcc is on PATH even
# when no emsdk is set for the directory, and fails when run.
if ! emcc --version > /dev/null 2>&1; then
  if [ -z "${NUNUI_WASM_IN_MISE:-}" ] && command -v mise > /dev/null &&
     mise where "emsdk@$EMSDK_VERSION" > /dev/null 2>&1; then
    # emsdk's Python must be 3.10 or later, and the host tools are built with
    # the system's compiler, not emsdk's clang.
    if [ "$(uname)" = Darwin ]; then
      export CC=${CC:-/usr/bin/clang} LD=${LD:-/usr/bin/clang} AR=${AR:-/usr/bin/ar}
    fi
    export EMSDK_PYTHON=${EMSDK_PYTHON:-$(mise which python3 2> /dev/null || command -v python3)}
    NUNUI_WASM_IN_MISE=1 exec mise exec "emsdk@$EMSDK_VERSION" -- "$0" "$@"
  fi
  echo "Building the PicoRuby Wasm needs emsdk $EMSDK_VERSION (emcc on PATH)." >&2
  echo "Install it as written in server/README.md." >&2
  exit 1
fi

(cd "$picoruby" && MRUBY_BUILD_DIR="$here/build" CONFIG="$here/mrbc-worker.rb" rake)
(cd "$picoruby" && MRUBY_BUILD_DIR="$here/build" CONFIG="$here/sim-worker.rb" rake)

mkdir -p "$vendor"
for bin in mrbc say-strings; do
  cp "$here/build/mrbc-worker/bin/$bin.mjs" "$here/build/mrbc-worker/bin/$bin.wasm" "$vendor/"
done
cp "$here/build/sim-worker/bin/picoruby.mjs" "$here/build/sim-worker/bin/picoruby.wasm" "$vendor/"
echo "$revision" > "$vendor/PICORUBY_REVISION"
echo "$inputs" > "$stamp"
echo "Built from PicoRuby $revision"
