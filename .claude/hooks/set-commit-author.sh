#!/bin/sh
# In Claude Code on the web, record the session owner as the commit author.
#
# The cloud environment signs commits with Claude's key, so GitHub verifies a
# commit only while its committer is Claude. This hook therefore sets only
# author.name and author.email; user.name and user.email (the committer) are
# left as the environment set them. Local sessions are not touched.

[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0

# Clear values left by an earlier session, so a failed lookup falls back to
# Claude as the author instead of someone else.
git config --global --unset-all author.name 2>/dev/null || true
git config --global --unset-all author.email 2>/dev/null || true

# gh's --jq is built in, so no external jq is needed. A blank profile name
# falls back to the login.
jq_filter='[.id, .login, ((.name // "") | gsub("^\\s+|\\s+$"; "")) as $n | if $n == "" then .login else $n end] | @tsv'
user=$(timeout 15 gh api user --jq "$jq_filter" 2>/dev/null)
id=$(printf '%s' "$user" | cut -f1)
login=$(printf '%s' "$user" | cut -f2)
name=$(printf '%s' "$user" | cut -f3)

if [ -n "$id" ] && [ -n "$login" ] && [ -n "$name" ]; then
  git config --global author.name "$name"
  git config --global author.email "$id+$login@users.noreply.github.com"
else
  printf '%s\n' '{"systemMessage": "set-commit-author: could not look up the GitHub user; commits will be authored by Claude"}'
fi
exit 0
