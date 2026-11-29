#!/bin/sh
# Deploy the API, the website and the web app to staging.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") [--dry-run] [--rollback]

Deploys the API (deployApi.sh), then the website (deployWebsite.sh), then the
web app (deployApp.sh) to staging, each checked on its public hostname before
the next starts. Every step is safe to rerun, so after a failure, fix it and
run this again.

  --dry-run   Build and bundle everything and list the API's unapplied
              migrations; upload nothing.
  --rollback  Deploy the web app first and the API last, for an older
              commit. Newer D1 migrations stay applied.
USAGE
}

deploy_args staging "$@"
deploy_all
