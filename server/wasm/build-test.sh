#!/usr/bin/env bash
# Tests build.sh without emsdk or PicoRuby: it runs a copy of build.sh in a
# temporary repository laid out like this one, with git repositories standing
# in for R2P2-ESP32 and PicoRuby, and stubs of rake, emcc and mise.
# Usage: server/wasm/build-test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

failures=0
fails() { ! "$@"; }
check() {
  local name=$1
  shift
  if "$@"; then
    echo "ok - $name"
  else
    echo "not ok - $name"
    failures=$((failures + 1))
  fi
}

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
commit() { git -C "$1" add -A && git -C "$1" commit -q -m "$2"; }

# The repository: server/wasm with the build files, and the submodules.
repo="$tmp/repo"
wasm="$repo/server/wasm"
r2p2="$repo/vendor/R2P2-ESP32"
picoruby="$r2p2/components/picoruby-esp32/picoruby"
mkdir -p "$wasm/mrbgems/gem" "$picoruby"
cp "$here/build.sh" "$wasm/"
echo "# mrbc" > "$wasm/mrbc-worker.rb"
echo "# sim" > "$wasm/sim-worker.rb"
echo "gem 1" > "$wasm/mrbgems/gem/gem.c"
git -C "$picoruby" init -q
echo "task :default" > "$picoruby/Rakefile"
echo "int a;" > "$picoruby/a.c"
commit "$picoruby" picoruby
# A gitlink in each index stands in for the submodule.
git -C "$r2p2" init -q
git -C "$r2p2" update-index --add --cacheinfo "160000,$(git -C "$picoruby" rev-parse HEAD),components/picoruby-esp32/picoruby"
git -C "$r2p2" commit -q -m r2p2
git -C "$repo" init -q
git -C "$repo" update-index --add --cacheinfo "160000,$(git -C "$r2p2" rev-parse HEAD),vendor/R2P2-ESP32"
git -C "$repo" add server
git -C "$repo" commit -q -m repo

# rake writes what the configs build and counts its runs; emcc only has to be
# found; mise runs the command with emcc on PATH.
bin="$tmp/bin"
emsdk="$tmp/emsdk"
misebin="$tmp/mise"
shims="$tmp/shims"
mkdir -p "$bin" "$emsdk" "$misebin" "$shims"
cat > "$bin/rake" << 'EOF'
#!/usr/bin/env bash
set -eu
echo run >> "$RAKE_LOG"
name=$(basename "$CONFIG" .rb)
mkdir -p "$MRUBY_BUILD_DIR/$name/bin"
for f in mrbc say-strings picoruby; do
  echo "$name $(date +%s%N)" > "$MRUBY_BUILD_DIR/$name/bin/$f.mjs"
  echo "$name" > "$MRUBY_BUILD_DIR/$name/bin/$f.wasm"
done
EOF
printf '#!/bin/sh\nexit 0\n' > "$emsdk/emcc"
cat > "$misebin/mise" << EOF
#!/usr/bin/env bash
set -eu
case "\$1" in
  where) exit 0 ;;
  which) exit 1 ;;
  exec) shift 2; [ "\$1" = -- ] && shift; PATH="$emsdk:\$PATH" exec "\$@" ;;
esac
EOF
# A mise shim of emcc with no emsdk set for the directory: found, but fails.
printf '#!/bin/sh\necho "mise ERROR No version is set for shim: emcc" >&2\nexit 1\n' > "$shims/emcc"
chmod +x "$bin/rake" "$emsdk/emcc" "$misebin/mise" "$shims/emcc"

# The commands of this machine without any emcc or mise: links to every other
# command on PATH, the first of each name as PATH finds it. A directory that
# has mise or emcc cannot just be left out, as it may be /usr/bin.
base="$tmp/system"
mkdir -p "$base"
IFS=: read -ra dirs <<< "$PATH"
for d in "${dirs[@]}"; do
  [ -d "$d" ] || continue
  for f in "$d"/*; do
    name=${f##*/}
    case "$name" in emcc | mise) continue ;; esac
    [ -x "$f" ] && [ ! -d "$f" ] && [ ! -e "$base/$name" ] && ln -s "$f" "$base/$name"
  done
done

export RAKE_LOG="$tmp/rake.log"
vendor="$repo/server/src/vendor"
runs() { [ -f "$RAKE_LOG" ] && wc -l < "$RAKE_LOG" | tr -d ' ' || echo 0; }
build() {
  : > "$RAKE_LOG"
  PATH="$1" bash "$wasm/build.sh" > "$tmp/out" 2>&1
}
with_emcc="$bin:$emsdk:$base"
with_mise="$bin:$misebin:$base"
with_shim="$bin:$shims:$misebin:$base"
without="$bin:$base"

check "builds the first time" build "$with_emcc"
check "runs rake for both configs" test "$(runs)" = 2
check "writes all the outputs" test -f "$vendor/mrbc.wasm" -a -f "$vendor/say-strings.mjs" -a -f "$vendor/picoruby.wasm"
check "writes the PicoRuby commit" test "$(cat "$vendor/PICORUBY_REVISION")" = "$(git -C "$picoruby" rev-parse HEAD)"

check "skips the same inputs" build "$without"
check "does not run rake then" test "$(runs)" = 0
check "says it is up to date" grep -q "up to date" "$tmp/out"

echo "gem 2" > "$wasm/mrbgems/gem/gem.c"
check "builds again when a file here changes" build "$with_emcc"
check "runs rake then" test "$(runs)" = 2

rm "$vendor/picoruby.wasm"
check "builds again when an output is missing" build "$with_emcc"
check "writes the missing output" test -f "$vendor/picoruby.wasm"

echo "int b;" >> "$picoruby/a.c"
check "builds again when PicoRuby has local changes" build "$with_emcc"
check "runs rake for the local changes" test "$(runs)" = 2

echo "gem 3" > "$wasm/mrbgems/gem/gem.c"
check "stops without emcc when it has to build" fails build "$without"
check "says emsdk is needed" grep -q "needs emsdk" "$tmp/out"
check "builds with mise's emsdk" build "$with_mise"
check "runs rake under mise" test "$(runs)" = 2

echo "gem 3b" > "$wasm/mrbgems/gem/gem.c"
check "stops with only a failing emcc" fails build "$bin:$shims:$base"
check "builds with mise's emsdk past a failing emcc shim" build "$with_shim"
check "runs rake under mise past the shim" test "$(runs)" = 2

git -C "$picoruby" stash -q
echo "int c;" > "$picoruby/c.c"
commit "$picoruby" moved
echo "gem 4" > "$wasm/mrbgems/gem/gem.c"
check "stops when PicoRuby is not the commit recorded" fails build "$with_emcc"
check "does not run rake then" test "$(runs)" = 0
check "asks for rake update" grep -q "rake update" "$tmp/out"

if [ "$failures" -gt 0 ]; then
  echo "$failures failed" >&2
  exit 1
fi
echo "all passed"
