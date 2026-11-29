# MSW (Mock Service Worker) Module

This directory contains the MSW setup that mocks the API in the browser. Only
test mode (`bun run server-test`, which the E2E tests use) turns it on; the
development server talks to a real API.

## File Structure

```text
src/msw/
├── enableMocking.ts  # Main initialization function (src/index.tsx imports it)
├── config.ts         # Configuration constants and utilities
├── worker.ts         # MSW service worker setup
├── handlers.ts       # All API mock handlers, assembled from routes/
├── routes/           # One module of routes per resource (tags, entries, ...)
├── analytics.ts      # The analytics aggregate, counted from the state
├── route.ts          # route(), the API hosts and the other-user guard
├── state.ts          # The mock API's mutable state, setters and reset
├── fixtures.ts       # The starting data the state is copied from
├── rows.ts           # Junctions, revisions and reorders, as backend-v2 keeps them
├── reads.ts          # Owners' data, `included`, and numbered and keyset pages
├── versions.ts       # Data versions, the version guard, backups and restores
├── documents.ts      # Pagination, lists, timestamps and errors as the API renders them
├── keyset.ts         # Keyset pages (`page[after]`) as the API renders them
├── requests.ts       # Request documents parsed (and refused) as the API does
├── browser.ts        # Window globals the E2E tests use
├── healthCheck.ts    # Health check utilities
├── requestCounter.ts # Request counting utilities for testing
└── README.md         # This file
```

## Usage

### In Application Code

`src/index.tsx` is what limits MSW to test mode:

```typescript
// src/index.tsx
// MSW only initializes in test mode (not in development)
if (import.meta.env.MODE === 'test') {
  const {enableMocking} = await import('./msw/enableMocking');
  await enableMocking();
}
```

### In Tests

```typescript
// Tests automatically get access to:
// window.__MSW_WORKER__ - The MSW worker instance
// window.resetMSWState - Function to reset mock data
// window.setRuntimeEntriesOverride - Function to replace the entries response
// window.__MSW_REQUESTS__ - Request counts (getCount, getAll, reset)
```

The WebdriverIO harness (`test/wdio.shared.conf.ts`) resets the mock data
after every test.

## Key Components

### `enableMocking.ts`

Main initialization function that:

1. Returns early unless the build is development or test
   (`MSW_CONFIG.isEnabled`). This check alone would also mock the development
   server; the test-only gate is the caller in `src/index.tsx`.
2. Starts MSW service worker
3. Exposes utilities globally
4. Performs a health check, which logs its outcome (a failure as an error)
   and never throws, so the app starts either way

### `handlers.ts`

Contains all API mock handlers: the guards, then each resource's routes from
`routes/` (`account`, `public`, `admin`, `tags`, `entries`, `reuses`,
`junctions`), over the stateful mock data in `state.ts`. Other modules read
its `let` bindings and replace them only through its setters;
`resetMSWState` restores the starting data (`fixtures.ts`). Each route
module is a list of `route(method, path, handler)` calls of named handler
functions (`createTag`, `patchAdminUser`, ...); new rows are built with
`rows.ts`'s `newMockTag` and `newMockEntry`, and single-resource documents
with `documents.ts`'s `withUser`. The routes:

- Tags and entries: list (keyset pages too), retrieve, create, update, delete,
  and tag reorders
- Tagging, untagging and junction reorders (`/tags_entries`)
- The signed-in user (`/user/`), their backup and restore (`/user/backup`,
  `/user/restore`), and their data versions (`/user/data_versions`, with
  activate and delete): a restore makes a new version, as the API's does
- Public user data (`/users/:username` and its `/tags`, `/entries`,
  `/tags_entries`)
- The admin API (`/admin/users`, whose `filter[search]` matches usernames and
  emails case-insensitively, a user's data, `/admin/audit_log`)
- Health check and authentication endpoints

Requests about the signed-in user's data are refused as the API refuses them
(`refuseAnotherVersion`): one naming another data version (`X-Data-Version`)
than the active one is a 409, and a write naming none a 400.

The write handlers keep that state as the API keeps its database. A rename,
an edit or a new junction gets a new revision (`date_updated`, past every
other of the user's rows in its table), and tagging and untagging do what the
API's triggers do (the entry's `tag_count`, the tag's `entry_count` and
`date_last_used`) and advance the entry's revision and junction linkage. Their
request documents are checked as the API checks them (`requests.ts`), with the
same error documents. `__tests__/src/msw/handlers.spec.ts`,
`junctionHandlers.spec.ts`, and `backupHandlers.spec.ts` cover this.

Every response is what the API would send, typed with
`@commandsnippets/api-shared`'s document types and built with
`documents.ts`. `__tests__/src/msw/contract.spec.ts` parses each one with
api-shared's schemas, and fails on a handler it does not check: add a new
handler's request there.

### `config.ts`

Centralized configuration:

- Service worker URL
- Request handling options
- Environment detection
- Health check settings

### `browser.ts`

Browser-specific utilities:

- Exposes MSW worker to `window.__MSW_WORKER__`
- Exposes reset function to `window.resetMSWState`
- Exposes `window.setRuntimeEntriesOverride` and the request counters
  (`window.__MSW_REQUESTS__`)

### `healthCheck.ts`

Checks that MSW answers its health endpoint, logging the outcome

### `worker.ts`

Creates the MSW service worker with all handlers

### `requestCounter.ts`

Provides request counting utilities for test assertions:

- Tracks API calls by method and URL
- Used in E2E tests to verify API interactions
