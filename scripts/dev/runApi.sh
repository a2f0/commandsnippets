#!/bin/sh
# Run the API on http://localhost:9001, as the web app expects, after applying
# the local D1 database's migrations. Arguments go to `wrangler dev`.
set -eu

repo_root=$(CDPATH='' cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root/packages/backend-v2"
if [ ! -f .dev.vars ]; then
  echo "$(basename -- "$0"): create packages/backend-v2/.dev.vars first: copy .dev.vars.example and fill in the OAuth client ids and secrets." >&2
  exit 1
fi
bun run db:migrate:local
exec bun run dev "$@"
