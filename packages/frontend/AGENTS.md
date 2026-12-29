# Frontend

Package guidance for `packages/frontend`; repo rules:
[../../AGENTS.md](../../AGENTS.md), commands: [README.md](README.md).

## Commands

Run from `packages/frontend`:

- Typecheck: `bun run compile`, never bare `tsc -b` (stale `.ts-out` in TS
  7.1).
- Lint/fix: `bun run lint` and `bun run fix`.
- Unit tests: `../../scripts/testing/runUnitTests.sh [spec...]`
  (`bun run unit -- --watch` fails: `unit` passes `--no-watch`).
- E2E: `../../scripts/testing/runWebdriverTests.sh` (headless) or
  `scripts/testing/runSpecHeadless.sh <spec>`; `bun run server-test` serves
  mocked API on <http://localhost:8081>.

## Architecture and traps

Read touched [docs/architecture.md](docs/architecture.md) sections first and
keep them current:

- **Feature flags**: gate in `src/lib/featureFlags/flags.ts`, never inline
  `environment !== 'production'`; remove the flag when shipping everywhere.
- **API contract**: use `@commandsnippets/api-shared` (`/responses`,
  `/messages`, types from `/requests`) and only `zod/mini`; branch on error
  `CODES`, never detail.
- **Router selectors**: read URLs via narrow `src/lib/router/` value selectors
  (`useRoute(route => route.page)`, `useRouteParam`); use `currentRoute()` and
  `navigate()` in handlers.
- **Forms & keyboard ownership**: both form kinds share
  `lib/state/editorOwnership.ts` and `hooks/useEditorOwnership.ts`. Read
  [editor lifetimes and keyboard ownership](docs/architecture.md#editor-lifetimes-and-keyboard-ownership)
  before touching forms, save flows, or keyboard shortcuts.
- **Top-level routes**: new routes in `src/routePaths.ts` must also be
  reserved usernames in [backend-v2](../backend-v2/README.md#access-and-auth).
- **MSW contract**: add a `contract.spec.ts` exchange for every new MSW route
  and type mock documents with `api-shared` types.

## Dependencies and TypeScript

- Manage deps from root via
  `bun run agent-tool bun add <pkg>@<ver> --exact --cwd packages/frontend` and
  commit root `bun.lock` (`@commandsnippets/api-shared` is `workspace:*`;
  [docs/dependencies.md](../../docs/dependencies.md)).
- No `any` or `as` casts; use `invariant(val, 'reason')` for null checks.

## Testing traps

- Changing E2E specs or `test/mocks/` requires running unit tests too
  (`../../scripts/testing/runUnitTests.sh`): unit specs import those mocks.
- jsdom starts signed out with empty IndexedDB and reset mock API
  (`__tests__/setup.ts`): use `signIn()` in `beforeEach` and `serveMockApi()`
  (no second MSW server); prefer `screen.findBy*` and
  `await act(async () => ...)`. Helpers:
  [testing setup](docs/architecture.md#testing-setup).
- E2E opens pages via `BasePage.signIn(path, {entries})` or `BasePage.open()`
  (waits for MSW); the harness resets MSW and `browser.currentTestErrors`
  after every test.
