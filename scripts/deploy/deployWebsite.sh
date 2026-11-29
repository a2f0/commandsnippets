#!/bin/sh
# Deploy the public website (packages/website) to one environment.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") <staging|production> [--dry-run] [--rollback]

Builds the website for the environment, deploys it, and checks that its pages
load.

  --dry-run   Build the website and bundle its Worker; upload nothing.
  --rollback  Deploy a commit older than origin/main's tip (to production;
              staging takes any commit).
              Newer D1 migrations stay applied, so the older build must
              work with the current schema.
USAGE
}

deploy_args "$@"
deploy_built_package website website
