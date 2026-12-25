# Dependency updates

This document holds reusable upgrade procedures and active constraints. Update
entries in place and remove resolved ones, linking the PR or upstream evidence
and the condition for revisiting each exception. Put each run's version inventory,
audits, validation, warnings, previews, and held groups in its upgrade PR; do not
append a dated journal here or in README. Existing advisory observations are
recheck targets, not a fresh audit. Keep private logs, credentials, plans, and
state out of public reports.

The frontend, backend-v2, api-shared and website are Bun workspaces of the root
`package.json`, which also owns the development tooling, including the
exact-pinned `@a2f0/agent-tool`. Each package declares its own dependencies in
its `package.json`; the root holds the one `bun.lock`, and the install settings,
`trustedDependencies` and any `overrides` that apply to every package (Bun reads
those only from the root `package.json` and `bunfig.toml`). Change a package's
dependencies in its manifest (for example `bun run agent-tool bun add
<name>@<version> --exact --cwd packages/<package>`), commit the root `bun.lock`
with that manifest, and validate every package the lockfile change reaches; a
dependency shared with another package can resolve differently there too.
Consumers reference api-shared as `workspace:*`, a link to its directory, so its
edits need no reinstall. Preserve minimum release age and verify that unrelated
package identities did not change.

The root `.mise.toml` pins Bun 1.5.0 and Node 26.15.1 for development and CI.
`mise.lock` beside it records their download URLs and checksums; regenerate it
with `mise lock` whenever `.mise.toml` changes, and commit both together. CI's
mise-action reads it in locked mode, so the setup action's mise `version` must
read the lockfile's format (format 4 needs mise 2026.11.1 or later): raise that
pin before the lock's format moves.
Keep the Bun pin and every package's `packageManager` declaration together. Keep
the Node pin, frontend `engines.node` and Node types compatible. Terraform
retains its specialized setup. Every manifest (the root and each package) pins
its dependencies to exact versions, peer dependencies included: no `^` or `~`
ranges (`scripts/checks/exactPins.test.ts` enforces it). Add with `--exact`, and
keep the one-day minimum release age, which the root `bunfig.toml` applies to
every package's new resolutions. Packages published from a2f0's own reviewed
repositories (`@a2f0/agent-tool` and `@a2f0/ct-client`) are exempt, by the
owner's decision, through `minimumReleaseAgeExcludes`; Bun matches exact names
only, so a new internal dependency must be added to that list. An offline
install lacking release timestamps does not justify disabling that policy.

## Compatibility groups

- Keep React, React DOM and their types compatible with MUI and the test renderer.
- Upgrade Vite with its React, HTML, PWA and analysis plugins. Run both staging
  and production builds, the unit suite and the WebdriverIO suite.
- Upgrade WebdriverIO with every `@wdio/*` runner, framework and reporter, browser
  driver tooling and the video reporter. A permissive peer range cannot replace
  a working browser run.
- Use the official `@wdio/video-reporter` with the same WebdriverIO 10.x group,
  not the community reporter's 9.x dependencies. The
  [v10 migration](https://webdriver.io/docs/v10-migration) requires promise-based
  `execute`, explicit custom-command options and held BiDi browsing contexts.
  Activate tabs to test real visibility; issuing commands on a held context
  does not activate it. Keep strict selectors enabled and identify the intended
  element instead of disabling their checks. The ESM-only
  [video reporter](https://webdriver.io/docs/video-reporter) needs an explicit
  `ffmpegPath` from the pinned installer and a synchronization deadline beyond
  its encoding budget. Validate a deliberate real-page failure and decode its
  nonempty video: passing browser tests or standalone screenshots prove neither
  reporter completion nor playback. Keep scratch configurations ESM too.
- MSW 3 uses the [migrated entrypoints](https://mswjs.io/docs/migrations/2.x-to-3.x):
  HTTP exports come from `msw/http` and utilities have individual entrypoints.
  Preserve `onUnhandledFrame` and await `worker.stop()` when adding shutdown.
  Regenerate `public/mockServiceWorker.js` with the chosen installed version
  (`bun run agent-tool bun x msw --cwd packages/frontend -- init public --no-save`
  from the root), then test the HTTP contracts and browser interception on the
  actual Node and browser runtimes. The directory is already recorded: without
  `--no-save`, the CLI copies the worker but prompts for manifest changes and
  can log `ExitPromptError` in a noninteractive run despite exiting zero.
- Keep the backend's `@cloudflare/vitest-plugin`, Wrangler, Miniflare and workerd
  aligned with their owners' declared versions, including owner-required
  prereleases. Keep coverage-istanbul on the exact same Vitest release and run
  both backend coverage gates after changing them. Validate native workerd
  companions as part of that graph, not as independent upgrades.
- Keep one exact TypeScript version in the root and every package. The website's
  `check` reads `.astro` files through `@astrojs/ts-content-mapper`, which needs
  TypeScript 7.1 or later, so upgrade it with TypeScript and Astro. Its
  `test/check.test.ts` proves that errors in `.astro` files still fail `check`.
- Keep one exact Biome version in the root and every package, and match each
  `biome.json` schema URL to it. Native optional packages in the Bun
  lockfile belong to the CLI release and must be regenerated by Bun.
  Recheck enabled nursery rules for renamed or promoted options on each upgrade.
  Prove activation with failing canaries and check inference against the actual
  installed graph, not only an isolated source snapshot. Preserve valid awaited
  React `act` calls when revisiting deferred thenability checks.

Frontend `compile` still needs `--force` with TypeScript 7.1.2, for the reason in
its [README](../packages/frontend/README.md#code-quality). Do not remove it on
the strength of a clean incremental run.
`commitlint.config.mts` reads subject types/length from `agent-tool.json`.
Full commitlint rules still run in commit-msg and the required PR-title check;
the shared tool's data-only subject checks do not replace those additional rules.

## Transitive security checks

Audit the root lockfile, which covers every package. Prefer an owner upgrade or
a targeted Bun refresh within the owner's supported range. No override is in use:
WebdriverIO's and Mocha's ranges accept the fixed Puppeteer browser downloader
and serialize-javascript.

`@wdio/utils` downloads browsers with `@puppeteer/browsers`. When its resolution
changes, run the frontend's `test:browser-acquisition` on
macOS and the Ubuntu acquisition job: it forces Chrome and Chromedriver into
an empty private cache, then reuses the resolved build without archive downloads.
`BROWSER_ACQUISITION_VERSION` selects an exact build for comparisons; without it,
the cold run resolves the stable channel once. A normal browser suite can select
system Chrome and miss the download path. Also test relative redirects,
redirect loops and refused or malformed redirect targets: errors must settle the
original request, not escape as unhandled errors or leave accepted partial
downloads. Keep it at 3.3.1 or later: 3.2.7 crashed on a redirect loop.

The upstream [Braces advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm),
[http-cache-semantics advisory](https://github.com/advisories/GHSA-ch52-4w7c-c8xp)
and [deepmerge advisory](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)
were withdrawn. Their still-present package versions do not make those withdrawn
reports active constraints; check upstream status before restoring any of these
entries.

Known constrained transitive dependencies include:

- Drizzle Kit's legacy `@esbuild-kit/core-utils` graph still includes esbuild
  0.18.20, affected by
  [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99).
  It is development tooling; do not expose its development server to untrusted
  websites or force an unsupported esbuild major beneath it. Revisit when
  Drizzle Kit removes or updates that legacy integration.
- markdownlint's math extension limits KaTeX to the vulnerable 0.16 line
  ([GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7)).
  Revisit when the linter supports KaTeX 0.18.2 or newer; validate the
  repository Markdown corpus rather than force that dependency independently.
  Avoid processing untrusted Markdown with the affected tooling.
- Mocha, Archiver's file traversal and Workbox still constrain Glob/Minimatch
  below the fixes for
  [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4),
  [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c),
  [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)
  and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4).
  Revisit supported owner releases that accept Glob 14.0.6 and Minimatch 11.0.8,
  then run the browser/video and production PWA integrations. These consumers
  use repository-controlled file patterns; do not force incompatible majors.
- Three HTML and SVG tools hold their parsers below the fixes: WebdriverIO's
  Cheerio (parse5 7, domutils 3, css-what 6), Astro's SVGO (domutils 3,
  css-what 7) and vite-plugin-html's node-html-parser (domutils 2, css-what 6).
  The advisories are denial of service through hostile markup and selectors,
  such as [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)
  and [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf);
  these tools read only this repository's pages and icons, at build or test
  time. Revisit when the owners accept parse5 8.1.1, domutils 4.1.0 and css-what
  8.1.0.
- Wrangler and Miniflare pin Undici and `ws` exactly, so `bun update --resolved`
  leaves those copies behind. `bun audit` can lag the maintainers' own
  advisories for both: check them, and prefer a newer Wrangler to an override.

For already-resolved transitives whose owners permit the fixed versions,
`bun run agent-tool bun update --resolved <transitive-name>...` refreshes their
lockfile resolutions without adding direct dependencies. The helper requires
unchanged manifests and non-target resolutions. When it refuses because children
must move too, name those children in the same command; if a new child is needed,
prefer a supported owner upgrade instead. Inspect every remaining nested
resolution: exact owner pins, such as Miniflare's Undici, remain fixed even
when the shared copy updates.
Report unavailable registry audits and release metadata as coverage limits,
separately from any known unresolved advisories.

## Infrastructure previews

Keep `upload_source_maps: false` explicit in the API, website and web app Worker
configurations, inherited by staging and production. Wrangler 4.150 changed
its deploy default to upload generated source maps; dependency updates must
preserve the existing opt-out unless that upload policy is intentionally changed.

Before a Terraform CLI, provider or module update, use the `.secrets` tier
credentials that `scripts/tf` loads and the real R2 backend for each of `zone`,
`staging` and `production`. Save a full refreshed plan with locking. From
`terraform/`, use `mktemp -d` to create a private directory outside the
checkout, pass its absolute path to
`scripts/tf <stack> plan -input=false -lock=true -out=<private-plan>`, and
redirect `scripts/tf <stack> show -json <private-plan>` to a JSON file there.
Inspect resource actions, drift, checks and deferred changes; reject deletions,
replacements and incomplete evidence. Keep both files private and remove them
after use. Backend-disabled validation and mocked module tests do not prove
production safety.

Before updating Wrangler or its coupled workerd/Miniflare packages, dry-run
the proposed CLI's deploys for each affected environment
(`bun run deploy:staging --dry-run`, `bun run deploy:production --dry-run`):
each bundles every Worker and names the API's unapplied migrations. Verify
existing account, Worker, route and binding identities separately: bundling
does not plan remote resources, and the migration list does not check what the
migrations do. Inspect pending SQL and migration semantics before any
application or deployment. `scripts/deploy/deployApi.sh` deploys the Worker
only when `wrangler d1 migrations list` prints `No migrations to apply`, so
check that the new CLI still prints it.

Feature-branch pushes and PR CI do not deploy. Every push to `main` or
`staging` can trigger remote D1 migrations and deployment when the repository
variable `BACKEND_V2_DEPLOY` is `true`. Re-read that variable before shipping
and require the same preview and identity checks before the workflow's
mutation.
Never apply, deploy, reset data or replace a resource to discover whether an
upgrade is safe.
