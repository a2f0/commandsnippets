#!/bin/sh
# Deploy the API, the website and the web app to production.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") [--dry-run] [--rollback]

Deploys the API (deployApi.sh), then the website (deployWebsite.sh), then the
web app (deployApp.sh) to production, each checked on its public hostname before
the next starts. Every step is safe to rerun, so after a failure, fix it and
run this again. Production takes the tip of origin/main, so pull first.

  --dry-run   Build and bundle everything and list the API's unapplied
              migrations; upload nothing.
  --rollback  Deploy a commit older than origin/main's tip, the web app
              first and the API last. Newer D1 migrations stay applied, so
              the older build must work with the current schema.
USAGE
}

deploy_args production "$@"
deploy_all
