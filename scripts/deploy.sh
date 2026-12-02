#!/usr/bin/env bash
# Usage: scripts/deploy.sh <branch>
# Deploys public/ and functions/ to the Pages project named in wrangler.toml, then checks that the new
# deployment answers and reaches its database. "main" is production; any other branch is a preview
# (staging database and bucket), and "staging" is the staging deployment.
# Run the migrations of that environment first (pnpm db:migrate with its DATABASE_URL).
# PAGES_PROJECT, R2_BUCKET and R2_BUCKET_STAGING, when set, replace the names in wrangler.toml for this deploy only.
set -euo pipefail
branch=${1:?usage: scripts/deploy.sh <branch>}
log=$(mktemp)
toml_backup=$(mktemp)
cp wrangler.toml "$toml_backup"
trap 'cp "$toml_backup" wrangler.toml; rm -f "$log" "$toml_backup"' EXIT

if [ -n "${PAGES_PROJECT:-}" ]; then sed -i.bak "s/^name = \".*\"/name = \"$PAGES_PROJECT\"/" wrangler.toml; fi
if [ -n "${R2_BUCKET:-}" ]; then sed -i.bak "s/^bucket_name = \"postbox-shots\"/bucket_name = \"$R2_BUCKET\"/" wrangler.toml; fi
if [ -n "${R2_BUCKET_STAGING:-}" ]; then sed -i.bak "s/^bucket_name = \"postbox-shots-staging\"/bucket_name = \"$R2_BUCKET_STAGING\"/" wrangler.toml; fi
rm -f wrangler.toml.bak

pnpm exec wrangler pages deploy --branch "$branch" --commit-dirty=true | tee "$log"
url=$(grep -oE 'https://[a-z0-9-]+\.[a-z0-9.-]+\.pages\.dev' "$log" | head -1)
[ -n "$url" ] || { echo "no deployment URL in the wrangler output" >&2; exit 1; }
echo "checking $url"

curl -fsS --retry 5 --retry-all-errors -o /dev/null "$url/widget.js"
curl -fsS --retry 5 --retry-all-errors -o /dev/null "$url/api/limits"
# An unknown key is looked up in the database, so a 401 means the Functions and the database work.
# A fresh deployment can answer 404 for a few seconds while its routes spread (curl --retry does not retry a 404), so wait up to a minute.
for _ in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'X-Project-Key: deploy-smoke-test' "$url/api/submit")
  [ "$code" = 401 ] && break
  sleep 3
done
[ "$code" = 401 ] || { echo "api/submit answered $code, expected 401" >&2; exit 1; }
echo "ok: $branch is live and reaches its database"
