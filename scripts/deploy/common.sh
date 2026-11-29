# shellcheck shell=sh
# Shared by the deploy scripts, which source it and define usage; it is not a
# command. POSIX sh, like the scripts that source it.

# The checkout of the sourcing script, which lives in scripts/deploy.
repo_root=$(CDPATH='' cd -P -- "$(dirname -- "$0")/../.." && pwd -P)

# Print a usage error for the calling script and exit 2.
deploy_usage_error() {
  echo "$(basename -- "$0"): $1" >&2
  usage >&2
  exit 2
}

# Set environment (staging or production) and dry_run (0 or 1) from the
# arguments; --help prints usage and exits.
deploy_args() {
  environment=''
  dry_run=0
  for deploy_arg in "$@"; do
    case "$deploy_arg" in
      staging | production)
        if [ -n "$environment" ] && [ "$environment" != "$deploy_arg" ]; then
          deploy_usage_error "name one environment, not $environment and $deploy_arg"
        fi
        environment=$deploy_arg
        ;;
      --dry-run) dry_run=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) deploy_usage_error "unknown argument: $deploy_arg" ;;
    esac
  done
  [ -n "$environment" ] ||
    deploy_usage_error 'name an environment: staging or production'
}

# Run Wrangler in a package's directory, on Node as the package scripts run it.
deploy_wrangler() {
  deploy_package=$1
  shift
  (cd "$repo_root/packages/$deploy_package" && bun x --no-install wrangler "$@")
}

# Run a package's script, such as `deploy:staging`.
deploy_package_script() {
  (cd "$repo_root/packages/$1" && bun run "$2")
}

# A deploy ships the checkout as committed, so refuse uncommitted or untracked
# files, which the builds would include. Production takes only commits on
# origin/main, each of which merged through CI gate; an older one is a rollback.
deploy_require_checkout() {
  if [ -n "$(git -C "$repo_root" status --porcelain)" ]; then
    echo "$(basename -- "$0"): commit or remove these files first; a deploy ships only committed code:" >&2
    git -C "$repo_root" status --short >&2
    exit 1
  fi
  [ "$environment" = production ] || return 0
  git -C "$repo_root" fetch --quiet origin main
  if ! git -C "$repo_root" merge-base --is-ancestor HEAD FETCH_HEAD; then
    echo "$(basename -- "$0"): production deploys only commits on origin/main, and HEAD ($(git -C "$repo_root" rev-parse --short HEAD)) is not on it." >&2
    exit 1
  fi
}

# Build a static package (the web app or the website) for $environment and
# deploy it, then check its hostname. A dry run builds and bundles only.
deploy_built_package() {
  deploy_package=$1
  deploy_target=$2
  if [ "$dry_run" = 1 ]; then
    deploy_package_script "$deploy_package" "build:$environment"
    deploy_wrangler "$deploy_package" deploy --dry-run --env "$environment"
    return
  fi
  deploy_require_checkout
  deploy_package_script "$deploy_package" "deploy:$environment"
  sh "$repo_root/scripts/deploy/verifyDeployment.sh" "$environment" "$deploy_target"
}

# Run one deploy script for $environment as a step of a full deploy.
deploy_step() {
  deploy_step_started=$(date +%s)
  echo "==> $1 ($environment)"
  if [ "$dry_run" = 1 ]; then
    sh "$repo_root/scripts/deploy/$2" "$environment" --dry-run
  else
    sh "$repo_root/scripts/deploy/$2" "$environment"
  fi
  echo "==> $1 done in $(($(date +%s) - deploy_step_started))s"
  echo
}

# Deploy every package to $environment. The API goes first, so no client runs
# ahead of the API it calls; the website next, since the app's pages name its
# preview image; the web app last. Each deploy checks its hostname before the
# next starts, so a failure stops the rest.
deploy_all() {
  deploy_all_started=$(date +%s)
  deploy_step API deployApi.sh
  deploy_step Website deployWebsite.sh
  deploy_step 'Web app' deployApp.sh
  if [ "$dry_run" = 1 ]; then
    echo "Dry run for $environment finished in $(($(date +%s) - deploy_all_started))s; nothing was uploaded."
  else
    echo "Deployed $(git -C "$repo_root" rev-parse --short HEAD) to $environment in $(($(date +%s) - deploy_all_started))s."
  fi
}
