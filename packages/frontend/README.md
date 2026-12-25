# Command Snippets Frontend

A command snippet tool for computer programmers and system administrators. It's
a tagging system that allows for user-defined ordering of both Tag and Entry
objects. The user's data is kept in IndexedDB (Dexie), synced with the API,
and the rest of the app's state in a zustand store saved in `localStorage`
(see [architecture](docs/architecture.md#state)). This package is available
on the web at <https://app.commandsnippets.com>.

## Development

### Prerequisites

Use the repository root's [quick start](../../README.md#quick-start) to
install the Bun and Node versions pinned in `../../.mise.toml`. Bun installs
dependencies and runs scripts; Vite, Vitest, WebdriverIO and Wrangler execute
on Node.

### Setup

```shell
# Install dependencies
bun install

# Start development server (http://localhost:8085)
bun run dev
```

The development server talks to the API on `http://localhost:9001`; start it
from `../backend-v2` ([development](../backend-v2/README.md#development)).

The git hooks are the repository's (`scripts/git/hooks`); install them from
the repository root with `bun install && bun run hooks:install`.

### Dependencies

This package is a Bun workspace of the repository root: `bun install`, here
or at the root, installs every package from the root `bun.lock`, with the
root `bunfig.toml` and the install fields of the root `package.json`, which
Bun reads only there:

- **Install layout:** an isolated `node_modules` (`bunfig.toml`), so code can
  import only the packages it declares.
- **New releases:** versions published less than a day ago are not installed
  (`bunfig.toml`), except a2f0's own packages, such as `@a2f0/ct-client`.
- **Install scripts:** only the packages in the root's `trustedDependencies`
  run theirs (the WebDriver and ffmpeg binaries, esbuild, workerd). This list
  replaces Bun's default allowlist for every package.
  - `msw`'s would rewrite `public/mockServiceWorker.js`; regenerate it after
    upgrading msw using the procedure in
    [dependency maintenance](../../docs/dependencies.md), which also covers
    updates and the indirect dependencies that `bun audit` flags.

### The API contract

`@commandsnippets/api-shared` (`../api-shared`, a workspace dependency) is the
API's contract as [zod](https://zod.dev) schemas. The API client types its
requests with it and parses every response it returns with it: a response
that does not fit fails the call, and never reaches the app's state or signs
anyone out ([architecture](docs/architecture.md#api)). It is TypeScript
source, which this package compiles and bundles with its own code:

- **Import the smaller entries:** `src/lib/api/` imports the response
  schemas from `@commandsnippets/api-shared/responses`, `CODES` from
  `/messages`, and only types from `/requests`, so the request-side schemas
  (the API's validation) stay out of the bundle. Type-only imports from the
  root entry compile away and are fine anywhere.
- **One zod, and only `zod/mini`:** zod is api-shared's peer dependency,
  and its sources' `import 'zod/mini'` resolves from where they are
  installed. `tsconfig-base.json`'s `paths` and Vite's `resolve.dedupe`
  (which Vitest shares) point it at this package's `zod`, so there is one
  copy, for the types and in the bundle. The schemas are zod/mini schemas
  (`z.ZodMiniType`), and `src/` uses zod/mini too: a runtime import of
  classic `zod` would bundle nearly all of it again
  (`__tests__/src/lib/api/zod.spec.ts` fails on one).
- **English messages:** zod/mini loads no locale, so `parseResponse.ts`
  loads English (`z.config(en())`) for the issues an `InvalidResponseError`
  describes.
- **Linked, not copied:** `node_modules/@commandsnippets/api-shared` links to
  `../api-shared`, so edits there show at once. Run `bun install` after
  changing its `package.json`, and commit the root `bun.lock` if it changes.
  CI runs this package's checks whenever `packages/api-shared/` changes.
- **Size:** see api-shared's [zod/mini](../api-shared/README.md#zodmini) for
  what the contract adds to this bundle.

## Code Quality

Check linting, formatting, import order, file names and unused code (Biome,
ls-lint, then knip; `bun run fix` fixes what Biome can):

```shell
bun run lint
bun run fix
```

Typecheck (`bun install` runs it too, as `prepare`):

```shell
bun run compile   # tsc -b --force
```

`--force` rebuilds every project each time (about a second) instead of
reusing `.ts-out`. A plain `tsc -b` compares the files it read last time, so
when an install only points a package's link at another version (a transitive
upgrade, say), it reports success without checking against the new types.
TypeScript 7.1.2 still does this. It did fix the stale declarations that
7.0.2 left after a global declaration file changed
(microsoft/typescript-go#4664). `__tests__/infra/compile.spec.ts` fails if
`compile` does either.

## Building

```shell
bun run build                # production bundle in build/
bun run build:staging        # or build:production: that mode's .env file
bun run build:analyze        # with bundle analysis (also: bun run analyze)
bun run clean                # remove build/
```

## Icons

The favicons, the Apple touch icon and the PWA manifest icons are rendered into
`public/` from the repository's brand sources (`../../assets/brand/`) by `bun
run images`, the pinned agent-tool's `images build` with the settings in
`../../agent-tool.json`. The dev, test-server and build scripts run it first,
and the outputs are gitignored; the workspace install provides the root's
agent-tool it uses. The app imports the logo and shared text-selection styles
from `../../assets/brand/` directly.

## Deploying

The deployed browser app uses CT for click analytics with generic page
identifiers. See [click tracking](../../docs/click-tracking.md) for environments,
privacy behavior and test isolation.

The app is a static single-page app served by a Cloudflare Worker
(`wrangler.jsonc`): files from `build/`, and `index.html` for any other path, so
client routes like `/:user/:tag` work. `public/_headers` adds security headers,
and the build adds per-file rules (`vite.config.ts`): year-long caching for the
fingerprinted files in `/assets/`, and, in production, `! X-Robots-Tag` on every
built file.

For a few seconds after a deploy, some of Cloudflare's servers can serve the new
page before others have its files. So a missing fingerprinted file under
`/assets/` answers 404 with `no-store` (`worker/index.ts`, which runs only when
no file matches), and the next load asks again. Never give `/assets/*` a caching
rule: it would cover missing files, and the pages of a user named `assets`, too.

Only production may appear in search results, and there only the root (the
sign-in page). Every other build mode adds `X-Robots-Tag: noindex, nofollow` to
the `/*` rule of the built `_headers` and a robots `noindex` meta to
`index.html` (`vite.config.ts`). Production keeps users' public pages
(`/:user`, `/:user/:tag`) out of search: no pattern tells a username from the
app's own routes (`/admin`, `/oauth/...`), so its built `_headers` starts with
`/:user` and `/:user/*` rules that send the header on every path below the
root, and every file of the build (not its directories: `/assets/<tag>` is a
page of a user named `assets`) detaches it again (`! X-Robots-Tag`), which
works only after those rules. The entries page adds
the robots meta on a user's page too (`src/components/RobotsNoindex.tsx`).
Never let two rules set the header on one path: rules of different patterns
merge, so the response would carry it twice. `public/robots.txt` allows
crawling everywhere, so crawlers can see the noindex. `index.html` has no
canonical URL or `og:url`: every route serves it, including users' public
pages, and naming the root would mark those duplicates of it. Its
`og:image` is the product's preview image on the production website
(`https://commandsnippets.com/og-image.png`, rendered by the website's
`bun run images`), so deploy the website first when that image changes.

From the repository root, `bun run deploy:app <staging|production>` deploys
the app alone, then waits until its hostname serves this package's version
(the `data-version` of `index.html`); `bun run deploy:staging` and
`bun run deploy:production` deploy it after the API and the website. See
[deploying](../../scripts/README.md#deploying). The deploy runs this
package's script:

```shell
bun run deploy:staging      # vite build --mode staging, then wrangler deploy
bun run deploy:production
```

Each environment's hostname is a custom domain in `wrangler.jsonc`, attached
by the deploy: `app-staging.commandsnippets.com` for staging and
`app.commandsnippets.com` for production. The app picks its
environment (API and OAuth callbacks) from that hostname, so it does not run
on workers.dev.

## Routes and the admin page

The first path segment is a username (`/:user/:tag`), so the app's own
top-level routes (`src/routePaths.ts`: `/admin`, `/oauth/...`) are reserved
usernames in the API: see backend-v2's
[reserved usernames](../backend-v2/README.md#access-and-auth).

`/admin` is for staff (`users.is_staff`): it lists accounts, deactivates and
reactivates them, marks them for deletion, opens their data (View data), and
shows the audit log, through the API's `/api/v1/admin`. A user's data opens
on their page (`/<username>`), read-only: a badge in the menu bar says so,
and nothing on the page creates, edits or reorders.
The page checks access with the API on every visit. Once their login or a
visit to the page has recorded it, staff get two tabs at the right of the menu
bar, User and Admin, to switch between their entries (the app as any user sees
it) and this page. Its menu bar leaves out what only works on the entries page
(the Tags and Entries menus, New Tag and New Entry); the User tab (for anyone
else, a link) goes back to your entries.

## Testing

### E2E Tests

Run the headless suite as CI does (it starts the test server):

```shell
../../scripts/testing/runWebdriverTests.sh
```

Or start the server and run tests in a single command (Chrome only):

```shell
bun run ci
bun run ci-headless
```

Start the testing server (on different port than normal development server), and
then run tests manually in a separate command:

```shell
bun run server-test
# in a different console tab
bun run test
bun run test-headless
```

Run a specific spec:

```shell
bun run server-test
bun run test -- --spec=test/specs/entries/entriesContextMenu/listsEntries.spec.ts
```

or

```shell
bun run test:spec test/specs/tags/tagContextMenu/allowsDeletingATag.spec.ts
bun run test:spec:headless test/specs/tags/search.spec.ts
```

### Unit Tests

Run unit tests (the script disables Node's experimental Web Storage, which
would replace jsdom's `localStorage`):

```shell
bun run unit
bun run unit __tests__/integration/reorderEntryList.spec.tsx
```

For watch mode, run `NODE_OPTIONS=--no-experimental-webstorage bunx vitest`
in a terminal.
