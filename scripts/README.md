# Repository scripts

Use package scripts as the normal entrypoints. Shared branch, commit, hook,
review, and PR mechanics come from the exact-pinned `@a2f0/agent-tool`;
`agent-tool.json` holds this repository's policy.

| Group | Purpose and entrypoints |
| --- | --- |
| `checks/` | Path classification for CI and the push gate's scoped steps (`pushScope.ts`), the backend deploy's branch-tip check (`ciBranchTip.sh`), PR-title commitlint, exact dependency pins, and policy tests; `bun run test:scripts` |
| `deploy/` | Staging and production deploys of the API, website and web app, their hostname checks, and the API's secrets; `bun run deploy:staging`, `bun run deploy:production` (see [Deploying](#deploying)) |
| `dev/` | Local launchers: `bun run dev:api` (on port 9001, after migrating the local database), `bun run dev:app` (8085), `bun run dev:website` (4321) |
| `git/hooks/` | The commit-message hook and agent-tool's push gate (`pre-push`, declared under `pushGate` in `agent-tool.json`); `bun run hooks:install` / `bun run hooks:check` |
| `testing/` | Frontend test launchers; `bun run test:unit`, `bun run test:browser`, `bun run test:browser-acquisition` |

Generic checks use `agent-tool run`; shared validation groups, including the
push gate's steps, use `agent-tool run-group`, and `agent-tool runs list` shows
their timings. `bun run test:scripts` also tests the deploy scripts and
launchers, against stubs of `bun` and `curl` in a throwaway checkout.

Deploys and launchers span the packages, so they live here; scripts tied to one
package stay with it. Backend administration is in
`packages/backend-v2/scripts/admin/` (`bun run manage` there); its schema and
configuration checks live in `packages/backend-v2/scripts/checks/`, with shared
migration fixtures in `packages/backend-v2/scripts/lib/`. Frontend single-spec
launchers live in `packages/frontend/scripts/testing/`
(`bun run test:spec` / `bun run test:spec:headless`). Terraform retains its
stack-aware `terraform/scripts/tf` entrypoint and infrastructure layout.

See [CI and merge requirements](../docs/ci-merge-gate.md) for gate semantics,
[dependency maintenance](../docs/dependencies.md) for upgrades, and each
application README for its test and deployment commands.

## Deploying

Deploys run by hand from a checkout. CI deploys only the API, and only while
the `BACKEND_V2_DEPLOY` repository variable is `true`; then each push to `main`
redeploys the production API, and each push to `staging` the staging API, over
a manual deploy or rollback (see
[CI and merge requirements](../docs/ci-merge-gate.md)). Wrangler uses its own
login (`bunx wrangler login`) or `CLOUDFLARE_API_TOKEN`. `<env>` is `staging`
or `production`:

| Command | Deploys |
| --- | --- |
| `bun run deploy:staging` | The API, then the website, then the web app, to staging |
| `bun run deploy:production` | The same, to production |
| `bun run deploy:everything` | Staging, then the same commit to production |
| `bun run deploy:api <env>` | The API alone: its D1 migrations, then the Worker |
| `bun run deploy:website <env>` | The website alone |
| `bun run deploy:app <env>` | The web app alone |
| `bun run deploy:verify <env> [api] [website] [app]` | Nothing: checks the live hostnames |
| `sh scripts/deploy/putApiSecrets.sh <env>` | The API Worker's OAuth secrets, from `.secrets` |

Each deploy installs the locked dependencies and refuses uncommitted or
untracked files, ignored `.env` files in the web app or website, and exported
`VITE_*` or `PUBLIC_*` variables and a `NODE_ENV` other than `production`, all
of which the builds would ship.
Production also takes only the tip of `origin/main`, so a checkout that was not
pulled cannot roll it back; check that commit's `CI gate` on `main` first,
since `main` can be red.

Pass `--rollback` to deploy an older commit of `origin/main` to production; at
the tip it is refused. A full rollback, on either environment, deploys the web
app first and the API last, since it takes away
what the newer API added. A rollback keeps newer D1 migrations, so the older
API must work with the current schema; otherwise restore the database to the
bookmark an API deploy printed, losing the writes since.

The API's deploy prints a D1 Time Travel bookmark to restore from before it
applies migrations, which Wrangler lists and, in a terminal, asks to confirm;
the Worker deploys only once none are left to apply.
Staging takes any commit, so a branch's migrations reach the staging database
before they merge (see
[backend deployment](../packages/backend-v2/README.md#deployment)). Each
package's deploy then waits (24 tries, 5 seconds apart) until its hostname
serves this checkout: the API's `API-Version` header and the app's
`data-version` match their package versions, and the website's pages load.
A release that leaves a package's version alone (one that changes only
`packages/api-shared`, say) passes that package's check at once, so the checks
show which version is live, not that the newest build is.

The full deploy goes API first, so no client runs ahead of the API it calls;
then the website, whose preview image the app's pages name; then the web app.
A full deploy checks the checkout and installs once, then takes that commit
through every step, even if `origin/main` moves meanwhile. A failed step stops
the rest, and every step is safe to rerun, so fix the failure and run the
deploy again. When a release removes something from the API
that older app builds read, deploy the app alone first.

`--dry-run`, on any deploy, installs the locked dependencies, builds every
package, bundles it with `wrangler deploy --dry-run`, and lists the API's
unapplied migrations, without uploading anything or checking the checkout.
