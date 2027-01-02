#!/bin/sh
# Deploys the Worker to the hostnames and the Cloudflare Access application given
# in the environment, so that they stay out of the repository. Put them in
# server/.envrc (with direnv) or export them before `pnpm run deploy`.
set -eu
: "${NUNUI_TALK_DOMAIN:?set the hostname for the device, such as nunui-talk.example.com}"
: "${NUNUI_DASHBOARD_DOMAIN:?set the hostname for the dashboard, such as nunui-dashboard.example.com}"
: "${NUNUI_VERSE_DOMAIN:?set the hostname where the AIs come to nunui-verse, such as nunui-verse.example.com}"
: "${ACCESS_TEAM_DOMAIN:?set the team domain of Cloudflare Access, such as example.cloudflareaccess.com}"
: "${ACCESS_AUD:?set the Application Audience (AUD) tag of the dashboard in Cloudflare Access}"
# NUNUI_VERSE_PUBLIC_DOMAIN may be left out: the hostname where anyone may read the
# threads of nunui-verse that the owner made public, such as
# nunui-board.example.com. Without it, none can be read.
# The new Worker needs the tables of the database first.
case " $* " in
  *" --dry-run "*) ;;
  *) wrangler d1 migrations apply DB --remote ;;
esac
exec wrangler deploy \
  --domain "$NUNUI_TALK_DOMAIN" \
  --domain "$NUNUI_DASHBOARD_DOMAIN" \
  --domain "$NUNUI_VERSE_DOMAIN" \
  ${NUNUI_VERSE_PUBLIC_DOMAIN:+--domain "$NUNUI_VERSE_PUBLIC_DOMAIN"} \
  --var "DASHBOARD_DOMAIN:$NUNUI_DASHBOARD_DOMAIN" \
  --var "VERSE_DOMAIN:$NUNUI_VERSE_DOMAIN" \
  --var "VERSE_PUBLIC_DOMAIN:${NUNUI_VERSE_PUBLIC_DOMAIN:-}" \
  --var "ACCESS_TEAM_DOMAIN:$ACCESS_TEAM_DOMAIN" \
  --var "ACCESS_AUD:$ACCESS_AUD" \
  "$@"
