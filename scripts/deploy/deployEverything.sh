#!/bin/sh
# Deploy everything to staging, then the same commit to production.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") [--dry-run] [--rollback]

Runs deployStaging.sh, then deployProduction.sh, so production gets the commit
staging just took, and only once staging's checks have passed. The commit must
be the tip of origin/main, as production requires, before staging takes it.

  --dry-run   Dry-run both.
  --rollback  Deploy a commit older than origin/main's tip to both.
USAGE
}

for arg in "$@"; do
  case "$arg" in
    staging | production)
      deploy_usage_error "takes no environment; it deploys staging, then production"
      ;;
  esac
done
deploy_args production "$@"
# Check and install once, as production requires; both deploys take this commit.
deploy_prepare
set --
[ "$dry_run" = 0 ] || set -- --dry-run
# Staging takes any commit, so only production needs --rollback.
sh "$repo_root/scripts/deploy/deployStaging.sh" "$@"
[ "$rollback" = 0 ] || set -- "$@" --rollback
sh "$repo_root/scripts/deploy/deployProduction.sh" "$@"
