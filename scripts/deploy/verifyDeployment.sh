#!/bin/sh
# Check that an environment's public hostnames serve this checkout.
set -eu

# shellcheck source=scripts/deploy/common.sh
. "$(dirname -- "$0")/common.sh"

usage() {
  cat <<USAGE
Usage: $(basename -- "$0") <staging|production> [api] [website] [app]

Checks that the API's API-Version header and the web app's data-version match
this checkout's package versions, and that the website's pages load; name
targets to check only those. A new deployment can take a moment to reach every
edge, so each check retries: DEPLOY_VERIFY_ATTEMPTS tries (24),
DEPLOY_VERIFY_DELAY seconds apart (5), each request allowed 10 seconds.
USAGE
}

environment=''
targets=''
for arg in "$@"; do
  case "$arg" in
    staging | production) deploy_set_environment "$arg" ;;
    api | website | app) targets="$targets $arg" ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) deploy_usage_error "unknown argument: $arg" ;;
  esac
done
[ -n "$environment" ] ||
  deploy_usage_error 'name an environment: staging or production'

if [ "$environment" = production ]; then
  api_url=https://api.commandsnippets.com
  app_url=https://app.commandsnippets.com
  website_url=https://commandsnippets.com
else
  api_url=https://api-staging.commandsnippets.com
  app_url=https://app-staging.commandsnippets.com
  website_url=https://website-staging.commandsnippets.com
fi
attempts=${DEPLOY_VERIFY_ATTEMPTS:-24}
delay=${DEPLOY_VERIFY_DELAY:-5}

package_version() {
  node -p 'require(process.argv[1]).version' "$repo_root/packages/$1/package.json"
}

fetch() {
  curl --fail --silent --show-error --max-time 10 "$@"
}

# Run a check until it passes, or fail after the last attempt.
retry() {
  retry_description=$1
  shift
  retry_attempt=1
  until "$@"; do
    if [ "$retry_attempt" -ge "$attempts" ]; then
      echo "FAIL: $retry_description: not after $attempts tries" >&2
      return 1
    fi
    retry_attempt=$((retry_attempt + 1))
    sleep "$delay"
  done
  echo "PASS: $retry_description"
}

api_serves_version() {
  api_headers=$(fetch --dump-header - --output /dev/null "$api_url/healthcheck") ||
    return 1
  api_live=$(printf '%s\n' "$api_headers" | tr -d '\r' |
    awk 'tolower($1) == "api-version:" { version = $2 } END { print version }')
  [ "$api_live" = "$api_version" ] && return 0
  echo "  $api_url serves API-Version ${api_live:-(none)}, not $api_version yet" >&2
  return 1
}

app_serves_version() {
  app_page=$(fetch "$app_url/") || return 1
  case "$app_page" in
    *"data-version=\"$app_version\""*) return 0 ;;
  esac
  echo "  $app_url does not serve version $app_version yet" >&2
  return 1
}

website_serves_pages() {
  for website_path in / /about/ /contact/ /privacy/ /terms/; do
    website_status=$(fetch --output /dev/null --write-out '%{http_code}' \
      "$website_url$website_path") || return 1
    [ "$website_status" = 200 ] && continue
    echo "  $website_url$website_path answers $website_status, not 200" >&2
    return 1
  done
}

for target in ${targets:-api website app}; do
  case "$target" in
    api)
      api_version=$(package_version backend-v2)
      retry "$api_url serves API-Version $api_version" api_serves_version
      ;;
    website)
      retry "$website_url serves its pages" website_serves_pages
      ;;
    app)
      app_version=$(package_version frontend)
      retry "$app_url serves version $app_version" app_serves_version
      ;;
  esac
done
