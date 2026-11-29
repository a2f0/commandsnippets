#!/bin/sh
# Run the website's Astro dev server on http://localhost:4321. Arguments go to
# `astro dev`.
set -eu

repo_root=$(CDPATH='' cd -P -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root/packages/website"
exec bun run dev "$@"
