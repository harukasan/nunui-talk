#!/usr/bin/env bash
# Tests preview.sh without Cloudflare: it runs a copy next to a copy of
# wrangler.jsonc, with a stub of wrangler that keeps what it was given.
# Usage: server/scripts/preview-test.sh
set -euo pipefail
server=$(cd "$(dirname "$0")/.." && pwd)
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

mkdir -p "$tmp/server/scripts" "$tmp/bin"
cp "$server/scripts/preview.sh" "$tmp/server/scripts/"
cp "$server/wrangler.jsonc" "$server/wrangler.preview-migrations.jsonc" "$tmp/server/"
cat > "$tmp/bin/wrangler" << 'EOF'
#!/usr/bin/env bash
echo "$*" >> "$LOG"
case "$1 $2" in
  "d1 info") [ -z "${NO_DATABASE:-}" ] && printf '{\n  "uuid": "11111111-2222-3333-4444-555555555555",\n  "name": "%s"\n}\n' "$3" ;;
  "d1 migrations") [ -z "${MIGRATION_FAILS:-}" ] ;;
  "preview --config") cp "$3" "$LOG.config" && [ -z "${PREVIEW_FAILS:-}" ] ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$tmp/bin/wrangler"

export LOG="$tmp/log"
preview() {
  rm -f "$LOG" "$LOG.config"
  (cd "$tmp/server" && env PATH="$tmp/bin:$PATH" ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com PREVIEW_ACCESS_AUD=preview-aud "$@" \
    sh scripts/preview.sh --name try) > "$tmp/out" 2>&1
}
logged() { grep -qF -- "$1" "$LOG"; }
no_config_left() { [ ! -e "$tmp/server/wrangler.preview.jsonc" ]; }

# What the preview would get, from the config that wrangler was given.
bindings() {
  node -e '
    const { readFileSync } = require("node:fs");
    const { previews } = JSON.parse(readFileSync(process.argv[1], "utf8").replace(/^\s*\/\/.*$/gm, ""));
    const { deepStrictEqual } = require("node:assert");
    deepStrictEqual(previews.d1_databases, [
      { binding: "DB", database_name: "nunui-talk-preview", database_id: "11111111-2222-3333-4444-555555555555" },
    ]);
    // These would be those of production.
    deepStrictEqual([previews.services, previews.workflows], [undefined, undefined]);
    deepStrictEqual([previews.vars.REQUIRE_ACCESS, previews.vars.REQUIRE_MTLS], ["true", "true"]);
  ' "$LOG.config"
}

check "makes a preview" preview
check "gives it only the database of the previews" bindings
check "applies the migrations to that database" logged "d1 migrations apply nunui-talk-preview --remote --config wrangler.preview-migrations.jsonc"
check "gives it the AUD of the previews" logged "--var ACCESS_AUD:preview-aud --name try"
check "never names the database of production" fails grep -qE 'nunui-talk( |$)' "$LOG"
check "removes the config" no_config_left

check "fails when the migrations fail" fails preview MIGRATION_FAILS=1
check "makes no preview then" fails logged "preview --config"
check "fails without the database" fails preview NO_DATABASE=1
check "makes no preview then either" fails logged "preview --config"
check "fails when the preview fails" fails preview PREVIEW_FAILS=1
check "removes the config then too" no_config_left
check "needs the AUD" fails preview PREVIEW_ACCESS_AUD=

[ "$failures" -eq 0 ]
