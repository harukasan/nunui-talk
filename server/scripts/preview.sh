#!/bin/sh
# Puts the checked out branch on its own URL at workers.dev, to look at the
# dashboard before a deploy. It uses the database nunui-talk-preview and never
# production's. Needs the same environment as scripts/deploy.sh, but the
# Application Audience (AUD) tag of the previews in place of the dashboard's.
set -eu
: "${ACCESS_TEAM_DOMAIN:?set the team domain of Cloudflare Access, such as example.cloudflareaccess.com}"
: "${PREVIEW_ACCESS_AUD:?set the Application Audience (AUD) tag of the previews in Cloudflare Access}"
database=nunui-talk-preview
id=$(wrangler d1 info "$database" --json --config wrangler.preview-migrations.jsonc |
  sed -n 's/.*"uuid": *"\([0-9a-f-]*\)".*/\1/p')
: "${id:?no id found for the database $database}"

wrangler d1 migrations apply "$database" --remote --config wrangler.preview-migrations.jsonc

# A preview needs the id of the database, which is not written in the repository.
# The copy is next to wrangler.jsonc, as its paths are relative to the file.
config=wrangler.preview.jsonc
trap 'rm -f "$config"' EXIT
sed "s/\"database_name\": \"$database\"/&, \"database_id\": \"$id\"/" wrangler.jsonc >"$config"
grep -q "$id" "$config" || { echo "wrangler.jsonc has no $database in previews" >&2; exit 1; }
wrangler preview --config "$config" \
  --var "ACCESS_TEAM_DOMAIN:$ACCESS_TEAM_DOMAIN" \
  --var "ACCESS_AUD:$PREVIEW_ACCESS_AUD" \
  "$@"
