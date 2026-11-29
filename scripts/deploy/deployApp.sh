#!/bin/sh
# Deploy the web app (packages/frontend) to one environment.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") <staging|production> [--dry-run] [--rollback]

Builds the web app for the environment, deploys it, and waits until the
environment's app serves this checkout's version.

  --dry-run   Build the app and validate the deploy; upload nothing.
  --rollback  Deploy a commit older than origin/main's tip (to production;
              staging takes any commit).
              Newer D1 migrations stay applied, so the older build must
              work with the current schema.
USAGE
}

deploy_args "$@"
deploy_built_package frontend app
