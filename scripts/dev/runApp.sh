#!/bin/sh
# Run the web app's Vite dev server on http://localhost:8085. Arguments go to
# `vite serve`.
set -eu

repo_root=$(CDPATH='' cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root/packages/frontend"
exec bun run dev "$@"
