# Command Snippets

Command Snippets is a command snippet tool for programmers and system
administrators: snippets are tagged, and both tags and snippets can be put in
a user-defined order. This repo is available on the web at
<https://commandsnippets.com>. The web app runs at
<https://app.commandsnippets.com> and its API at
<https://api.commandsnippets.com>.

This repository contains the application and its infrastructure as a monorepo.
Each directory retains the commit history of its original repository.

## Quick start

Install [mise](https://mise.jdx.dev/getting-started.html) and activate it in
your shell, then run these commands from the repository root:

```sh
mise install
bun install --frozen-lockfile
bun run hooks:install

# The API, on http://localhost:9001, after migrating its local database
cp packages/backend-v2/.dev.vars.example packages/backend-v2/.dev.vars
# ...fill in the OAuth client ids and secrets in .dev.vars, then:
bun run dev:api

# The web app, on http://localhost:8085 (in a second terminal)
bun run dev:app
```

`bun run dev:website` serves the website on <http://localhost:4321>.

The root `.mise.toml` pins Bun and Node for every package and for CI. Bun
installs dependencies and runs scripts; tools such as Vite, Vitest, WebdriverIO
and Wrangler continue to execute on Node. The packages are
[Bun workspaces](https://bun.com/docs/install/workspaces) of the root
`package.json`, which also holds the shared tooling: one
`bun install --frozen-lockfile`, from the root or any package, installs
everything from the root `bun.lock`, with the install settings in the root
`bunfig.toml`.

## Layout

| Directory | Contents |
| --- | --- |
| [`packages/api-shared/`](packages/api-shared/README.md) | API contract (zod schemas) shared by the API and its clients |
| [`packages/backend-v2/`](packages/backend-v2/README.md) | Cloudflare Workers API |
| [`packages/frontend/`](packages/frontend/README.md) | Web client |
| [`packages/website/`](packages/website/README.md) | Public website (Astro) |
| `assets/brand/` | Shared selection styles and SVG sources for the logo, web icons and link-preview image |
| [`scripts/`](scripts/README.md) | Deploys, local launchers, repository checks, tracked hooks, and test launchers |
| `docs/` | CI merge gate, click tracking, and dependency update guidance |
| [`terraform/`](terraform/README.md) | Cloudflare zone and databases (Terraform stacks, state in R2) |

## Checks

These root entrypoints run the frontend's tests with the commands GitHub
Actions uses, after the install above:

```sh
bun run test:unit      # Vitest
bun run test:browser   # headless WebdriverIO suite (Chrome)
```

`bun run check` runs the root lint (`bun run lint`: Biome, knip, markdownlint
and the binary-file check; `bun run fix` writes Biome's and markdownlint's
fixes), shell lint, typechecking, script tests, and managed-skill checks. Each
package README documents its own checks and, for the deployed packages, their
deployment.

## Deploying

Deploys run by hand from a checkout (CI deploys only the production API, and
only when configured): `bun run deploy:staging` deploys the API, the website
and the web app to staging, and `bun run deploy:production` does the same for
the tip of `origin/main`. Each checks the live hostnames before it finishes.
See [deploying](scripts/README.md#deploying) for single-package deploys,
rollbacks, dry runs and the API's secrets.

## Documentation

- [CI and merge requirements](docs/ci-merge-gate.md): the `CI gate` lanes,
  local hooks and their migration, and deploy conditions.
- [Dependency maintenance](docs/dependencies.md): update boundaries, supported
  tool combinations, and deployment previews.
- [Click tracking](docs/click-tracking.md): the analytics the deployed website
  and web app send, per environment.
