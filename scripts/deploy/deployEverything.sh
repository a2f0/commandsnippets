#!/bin/sh
# Deploy everything to staging, then the same commit to production.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") [--dry-run]

Runs deployStaging.sh, then deployProduction.sh, so production gets the commit
staging just took, and only once staging's checks have passed. The commit must
be on origin/main, as production requires, before staging takes it.

  --dry-run   Dry-run both.
USAGE
}

deploy_args production "$@"
if [ "$dry_run" = 1 ]; then
  sh "$repo_root/scripts/deploy/deployStaging.sh" --dry-run
  sh "$repo_root/scripts/deploy/deployProduction.sh" --dry-run
else
  deploy_require_checkout
  sh "$repo_root/scripts/deploy/deployStaging.sh"
  sh "$repo_root/scripts/deploy/deployProduction.sh"
fi
