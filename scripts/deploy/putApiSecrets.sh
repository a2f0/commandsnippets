#!/bin/sh
# Upload the API Worker's secrets for one environment from .secrets.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") <staging|production> [--dry-run]

Uploads the API Worker's OAuth secrets (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET,
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) from the tier's worker.env in the
gitignored .secrets link: .secrets/staging for staging, .secrets/prod for
production. Only those lines of the file are sent, and no value is printed.
Secrets persist across deploys, so run this once for a new Worker, which must
be deployed first, and again only to rotate them.

  --dry-run   Check the file and name the secrets; upload nothing.
USAGE
}

for arg in "$@"; do
  [ "$arg" != --rollback ] || deploy_usage_error 'unknown argument: --rollback'
done
deploy_args "$@"

names='GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET'
tier=$environment
[ "$tier" = production ] && tier=prod
file="$repo_root/.secrets/$tier/worker.env"
if [ ! -f "$file" ]; then
  echo "$(basename -- "$0"): $file is missing." >&2
  exit 1
fi
for name in $names; do
  if ! grep -q "^$name=." "$file"; then
    echo "$(basename -- "$0"): $file has no value for $name." >&2
    exit 1
  fi
done

if [ "$dry_run" = 1 ]; then
  echo "Would upload to the $environment API Worker: $names"
  exit 0
fi
grep -E '^(GITHUB|GOOGLE)_CLIENT_(ID|SECRET)=' "$file" |
  deploy_wrangler backend-v2 secret bulk --env "$environment"
