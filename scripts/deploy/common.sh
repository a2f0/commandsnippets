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

# Set environment to staging or production, refusing a second, different one.
deploy_set_environment() {
  if [ -n "$environment" ] && [ "$environment" != "$1" ]; then
    deploy_usage_error "name one environment, not $environment and $1"
  fi
  environment=$1
}

# Set environment, dry_run and rollback (each flag 0 or 1) from the arguments;
# --help prints usage and exits.
deploy_args() {
  environment=''
  dry_run=0
  rollback=0
  for deploy_arg in "$@"; do
    case "$deploy_arg" in
      staging | production) deploy_set_environment "$deploy_arg" ;;
      --dry-run) dry_run=1 ;;
      --rollback) rollback=1 ;;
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

# Run a package's script, such as `deploy:staging`, without Bun loading .env
# files into it: the builds read their own for their mode.
deploy_package_script() {
  (cd "$repo_root/packages/$1" && bun --no-env-file run "$2")
}

# Print an error for the calling script and exit 1.
deploy_fail() {
  echo "$(basename -- "$0"): $1" >&2
  exit 1
}

# A deploy ships the checkout as committed, so refuse uncommitted or untracked
# files, which the builds would include, ignored .env files, which Vite and
# Astro would build in, exported VITE_ or PUBLIC_ variables, which would
# override the tracked .env.<mode> files, and a NODE_ENV other than production.
deploy_require_committed() {
  deploy_changes=$(git -C "$repo_root" status --porcelain --untracked-files=all)
  deploy_env_files=$(git -C "$repo_root" ls-files --others --ignored \
    --exclude-standard -- 'packages/frontend/.env*' 'packages/website/.env*')
  deploy_env_vars=$(env | sed -n -E 's/^((VITE|PUBLIC)_[A-Za-z0-9_]*)=.*/\1/p' |
    paste -sd ' ' -)
  [ -z "$deploy_env_vars" ] ||
    deploy_fail "unset these variables first; the builds would read them: $deploy_env_vars"
  [ "${NODE_ENV:-production}" = production ] ||
    deploy_fail "unset NODE_ENV ($NODE_ENV) first; Vite would make a $NODE_ENV build."
  [ -z "$deploy_changes$deploy_env_files" ] && return 0
  echo "$(basename -- "$0"): commit or move aside these files first; a deploy ships only committed code:" >&2
  [ -z "$deploy_changes" ] || printf '%s\n' "$deploy_changes" >&2
  [ -z "$deploy_env_files" ] || printf '%s\n' "$deploy_env_files" | sed 's/^/!! /' >&2
  exit 1
}

# Production takes the tip of origin/main, which merged through a pull request,
# so a checkout that was not pulled cannot roll it back; an older commit of
# origin/main needs --rollback, and only an older one takes it.
deploy_require_main() {
  git -C "$repo_root" fetch --quiet origin main
  deploy_head=$(git -C "$repo_root" rev-parse --short HEAD)
  deploy_main=$(git -C "$repo_root" rev-parse --short FETCH_HEAD)
  if [ "$deploy_head" = "$deploy_main" ]; then
    [ "$rollback" = 0 ] ||
      deploy_fail "HEAD ($deploy_head) is the tip of origin/main; --rollback is for older commits."
    return 0
  fi
  git -C "$repo_root" merge-base --is-ancestor HEAD FETCH_HEAD ||
    deploy_fail "production deploys only commits on origin/main, and HEAD ($deploy_head) is not on it."
  [ "$rollback" = 1 ] ||
    deploy_fail "HEAD ($deploy_head) is behind origin/main ($deploy_main): pull, or pass --rollback to deploy this older commit to production."
  echo "Rolling production back to $deploy_head; origin/main is at $deploy_main."
}

# Whether DEPLOY_CHECKED_COMMIT says an earlier step of this run made the
# checks this one needs, for this commit. A production check covers staging
# and dry runs, and a staging check covers dry runs.
deploy_checked() {
  case "${DEPLOY_CHECKED_COMMIT:-}" in
    "production $deploy_commit") return 0 ;;
    "staging $deploy_commit") [ "$environment" = staging ] || [ "$dry_run" = 1 ] ;;
    "dry-run $deploy_commit") [ "$dry_run" = 1 ] ;;
    *) return 1 ;;
  esac
}

# Check the checkout (unless this is a dry run) and install the locked
# dependencies, so a checkout pulled without an install cannot build with stale
# ones. A run does this once: it records what it checked, and for which commit,
# in DEPLOY_CHECKED_COMMIT (internal to a run) for the steps it starts, so
# origin/main moving during a full deploy cannot stop its later steps. Each
# step still refuses files changed since.
deploy_prepare() {
  deploy_commit=$(git -C "$repo_root" rev-parse HEAD)
  if deploy_checked; then
    [ "$dry_run" = 1 ] || deploy_require_committed
    return 0
  fi
  if [ "$dry_run" = 1 ]; then
    DEPLOY_CHECKED_COMMIT="dry-run $deploy_commit"
  else
    deploy_require_committed
    [ "$environment" != production ] || deploy_require_main
    DEPLOY_CHECKED_COMMIT="$environment $deploy_commit"
  fi
  (cd "$repo_root" && bun install --frozen-lockfile)
  export DEPLOY_CHECKED_COMMIT
}

# Build a static package (the web app or the website) for $environment and
# deploy it, then check its hostname. A dry run builds and bundles only.
deploy_built_package() {
  deploy_package=$1
  deploy_target=$2
  deploy_prepare
  if [ "$dry_run" = 1 ]; then
    deploy_package_script "$deploy_package" "build:$environment"
    deploy_wrangler "$deploy_package" deploy --dry-run --env "$environment"
    return
  fi
  deploy_package_script "$deploy_package" "deploy:$environment"
  sh "$repo_root/scripts/deploy/verifyDeployment.sh" "$environment" "$deploy_target"
}

# Run one deploy script for $environment, with this run's flags, as a step of
# a full deploy.
deploy_step() {
  deploy_step_label=$1
  deploy_step_script=$2
  deploy_step_started=$(date +%s)
  echo "==> $deploy_step_label ($environment)"
  set -- "$environment"
  [ "$dry_run" = 0 ] || set -- "$@" --dry-run
  [ "$rollback" = 0 ] || set -- "$@" --rollback
  sh "$repo_root/scripts/deploy/$deploy_step_script" "$@"
  echo "==> $deploy_step_label done in $(($(date +%s) - deploy_step_started))s"
  echo
}

# Deploy every package to $environment. The API goes first, so no client runs
# ahead of the API it calls; the website next, since the app's pages name its
# preview image; the web app last. A rollback takes away what the newer API
# added, so it goes the other way, as when a release removes something from the
# API. Each deploy checks its hostname before the next starts, so a failure
# stops the rest.
deploy_all() {
  deploy_all_started=$(date +%s)
  deploy_prepare
  if [ "$rollback" = 1 ]; then
    deploy_step 'Web app' deployApp.sh
    deploy_step Website deployWebsite.sh
    deploy_step API deployApi.sh
  else
    deploy_step API deployApi.sh
    deploy_step Website deployWebsite.sh
    deploy_step 'Web app' deployApp.sh
  fi
  if [ "$dry_run" = 1 ]; then
    echo "Dry run for $environment finished in $(($(date +%s) - deploy_all_started))s; nothing was uploaded."
  else
    echo "Deployed $(git -C "$repo_root" rev-parse --short HEAD) to $environment in $(($(date +%s) - deploy_all_started))s."
  fi
}
