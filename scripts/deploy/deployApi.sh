#!/bin/sh
# Deploy the API Worker (packages/backend-v2) to one environment.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") <staging|production> [--dry-run] [--rollback]

Prints a D1 Time Travel bookmark to restore from, applies the D1 migrations,
deploys the API Worker, and waits until the environment's API serves this
checkout's version. Migrations go first, so each must work with the Worker
still running (packages/backend-v2/README.md#deployment).

  --dry-run   List the unapplied migrations and bundle the Worker; change
              nothing.
  --rollback  Deploy a commit older than origin/main's tip (to production;
              staging takes any commit).
              Newer D1 migrations stay applied, so the older build must
              work with the current schema.
USAGE
}

deploy_args "$@"
deploy_prepare

if [ "$dry_run" = 1 ]; then
  deploy_wrangler backend-v2 d1 migrations list DB --remote --env "$environment"
  deploy_wrangler backend-v2 deploy --dry-run --env "$environment"
  exit 0
fi

echo "Bookmark to restore $environment's database to if this release goes wrong"
echo "(bun x wrangler d1 time-travel restore DB --env $environment --bookmark <bookmark>,"
echo "from packages/backend-v2):"
deploy_wrangler backend-v2 d1 time-travel info DB --env "$environment"
deploy_wrangler backend-v2 d1 migrations apply DB --remote --env "$environment"
# Declining Wrangler's confirmation still exits 0, so deploy the Worker only
# once nothing is left to apply.
pending=$(deploy_wrangler backend-v2 d1 migrations list DB --remote --env "$environment")
case "$pending" in
  *'No migrations to apply'*) ;;
  *)
    printf '%s\n' "$pending" >&2
    deploy_fail "$environment's database still has migrations to apply, so the Worker was not deployed."
    ;;
esac
deploy_package_script backend-v2 "deploy:$environment"
sh "$repo_root/scripts/deploy/verifyDeployment.sh" "$environment" api
