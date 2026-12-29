# Frontend architecture

How the web client is built: its state and data sync, the HUD's timings,
feature flags, the API client, the source layout, routing, list rendering and
the test setup. Paths in code spans are relative to `packages/frontend`.
Agent rules for working here are in [AGENTS.md](../AGENTS.md).

## State

The user's data (tags, entries, junctions) is in IndexedDB, synced with the
API; everything else the app keeps is a zustand store.

- **App state**: `src/lib/state/appState.ts`, a zustand store (`useAppState`)
  of who is signed in, their preferences and what the UI is doing. The
  signed-in user and their preferences (theme, sort orders, tag counts) are
  saved to `localStorage` (`commandsnippets-<environment>`, zustand's persist
  format, merged over the defaults); the rest starts afresh with each page.
  Tabs share it: a tab saves only while the saved sign-in is the one it
  last read or wrote, so a stale tab never saves its user back over another
  tab's sign-in (`guardedStorage`).
  The tag sidebar's width is also saved here (200px by default). Its right
  edge resizes by pointer or arrow keys; double-click or Enter resets it.
  `TagSidebarLayout` shares the clamped width with the sidebar, header and
  tag search through `--tag-sidebar-width`, keeping them aligned without
  rendering the lists again on each pointer move.
  Components read one field with a selector
  (`useAppState(state => state.tagSortOrder)`), or the whole state with
  `useAppConfig()`: one object that stays the same across renders (a safe
  hook dependency) and reads the current state on every access, rendering
  again when a field it read changes (`useSyncExternalStore`, so a change
  before it subscribed counts too). Code outside React uses
  `useAppState.getState()`. `resetApplicationState()` signs out here: every
  setting back to its default; `signOut()` ends the API's session first (the
  logout menus).
- **Signing out deletes the user's data**: the store deletes a user's IndexedDB
  database whenever `loggedInUser` leaves them, however it happens (the menu,
  the cookie gone, a session the API ended, another sign-in; `endSyncSession`),
  unless writes are still queued in it (the session expired offline, say): it is
  kept, queue and all, and the user's next sign-in here sends them
  (`discardQueued` deletes it all the same). `signedOutDataCleanedUp()` settles
  once that is done. The logout menus sign out through `requestSignOut`
  (`src/lib/state/signOutWarning.ts`): the queue is sent first (waiting
  `signOutTiming.flushWaitMs` at most), and writes still unsent bring up a
  warning (`SignOutWarning`): stay, sign out keeping them on this device, or
  discard them (`signOut({discardQueued: true})`). Kept data is bound to the
  account's id (`bindOwner` in `src/lib/sync/accountBinding.ts`, before any
  flush or sync; `claimData` at sign-in): another account that takes a deleted
  account's name never sees its data nor sends its queue. Writes hold the
  database's Web Lock shared and the cleanup holds it exclusively
  (`withDataLock`), so a write another tab makes meanwhile is never deleted
  unsent.
- **The user's data**: `src/lib/db/database.ts`, a Dexie database per
  environment and signed-in user (`commandsnippets-<environment>-<username>`)
  of tags, entries and junctions (deleted ones too) as api-shared's
  resources, the sync's `cursors`, and the queued writes (`outbox`; schema
  version 2). Every row is keyed by its owner's
  username (`[owner+id]`): the signed-in user's own data, and for staff the
  data of other users they read, sit side by side, and every query names
  whose. `src/lib/sync/session.ts` opens the database for the signed-in user,
  with a session per owner (`syncSession(username, owner)`: its sync, and
  `readOnly` for another user's); sessions end when another tab deletes or
  upgrades the database, and the next opens it anew.
- **Another user's data (staff)**: on another user's page (`/:user`), staff read
  that user's full data (`useOwner` in `src/lib/data/hooks.ts`). It syncs
  through the admin API's read-only routes (`adminSyncApi`, `GET
  /admin/users/:id/tags` ...) into the signed-in user's database under that
  user's name, and signing out deletes it with the rest. The page is read-only:
  a badge in the menu bar (`ReadOnlyBadge`), no New Tag or New Entry, no tag or
  list context menus, only Copy and Get Info on an entry's, no drag and drop
  (`useReadOnly`), and a read-only session's writes throw `ReadOnlyError` before
  anything is sent. The admin users table opens it (View data).
- **Public user pages**: guests and non-staff visitors use the same
  `/:user/:tag` and `/:user?entries=all` routes, read-only. Tags and entries
  default to private; owners toggle each in its context menu. An entry must
  be public and have at least one live public tag; private tags and links
  are omitted, and public untagged lists are empty. `publicSyncApi` reads
  `/users/:username` and its collection routes with public access pinned.
  `publicSyncSession` uses `commandsnippets-public-<environment>`, separate
  from full owner/staff caches. Each owner's `public_revision` invalidates
  their rows and cursors together; a generation change during pagination
  clears that owner's cache and restarts the sync. An unavailable owner
  clears their public cache. Collection sync still runs every half minute.
- **What the UI shows**: `src/lib/data/hooks.ts`, live queries of the
  owner's rows in the database (Dexie's `liveQuery`: `useTags`,
  `useTagEntries`, `useEntries('all' | 'untagged')`, of the session
  `useSession` gives), so a list shows each change the moment a sync or a
  write stores it, in any tab. The tags are one query per session that
  every reader shares (the tag list, the entry list), and `useTagNamed`
  looks the tag shown up in it: a tag switch reads only the tag's entries.
  Under each entry, the list shows its other tags as plain labels
  (`EntryTags`): all of them in the all-entries list, all but the tag
  shown in a tag's. `useEntryTagNames` reads them for the whole list in one
  query of the owner's junctions, which a tag switch does not run again.
  The reads the hooks share with the writes (a tag's junctions and
  entries, a row by its id or local id) are `src/lib/data/queries.ts`.
  `src/lib/data/sort.ts` sorts and
  searches them (case-insensitively in any script, as the API's search).
  Deleted tags and entries are left out; untagged entries are those in no
  tag.
- **Writes, local first**: `src/lib/data/writes.ts` (using the shared
  transaction, lock, and validation primitives in `src/lib/data/writeCore.ts`)
  changes the database at once and queues the write in the same transaction
  (the `outbox` table, `src/lib/sync/outbox.ts`), so the app works offline and
  no write waits on the network; then the queue is flushed, not waited for. What
  a queued write names is `queuedWrite.ts`, how it is sent `send.ts`, and when
  it was made `made.ts` (all in `src/lib/sync/`). Rows made here
  have local ids (`local-...`, `localIds.ts`) until their create reaches
  the API, whose id then replaces it everywhere (rows, queued writes:
  `adopt.ts`; the selection in every tab: `subscribeRemaps` in `remaps.ts`,
  over a `BroadcastChannel`). The row keeps its
  local id (`localId`), and the lists key rows by it (`keyOfRow`), so a row,
  and an editor open on it, stays the same component. A queued tag or entry
  create sends its local id as `client_id`, so a retry makes it once, and a
  sync that reads the row it made before its answer came (a lost answer)
  adopts it (`adoptCreates`): the create is unqueued and the API's id
  replaces the local one, so the row is never shown twice. Writes are
  checked against api-shared's request schemas first (`InvalidWriteError`):
  one the API would refuse is never queued, and its editor keeps it.
  `writeIdentity.ts` captures the bound account and held version before the
  write joins the lifecycle-lock queue. Every local write rechecks that snapshot
  inside the mutation transaction, so a queued create cannot leak its draft
  into a replacement account, even without a reused row ID. An unbound account
  is not a wildcard: a later binding requires a fresh attempt. OAuth binds
  before publishing sign-in; a refused racing attempt preserves its draft.
- **Keyboard shortcuts**: an entry's `kind` is `snippet` or `shortcut`
  (the editor's Keyboard shortcut checkbox). A shortcut's body is keys in
  text (`ctrl + b, c`: `+` together, `,` in turn, a line each), which
  `lib/keySequence.ts` parses and `KeySequence` draws as `<kbd>` keycaps,
  in the list, the editor's preview and its page. Words that name no key
  stay text. Nothing copies a shortcut: it has no copy icon or Copy, and a
  click or Enter only selects it (`lib/entryKind.ts`'s `isShortcut`).
  View > All Entry Types, Keyboard Shortcuts or Text Entries (the saved
  `entryKindFilter`; one saved that is no filter reads as all) limits
  every entry list to one kind (`useShownEntries`), with a note when it
  hides every entry a list (searched) holds, and starts a new entry as a
  shortcut while only shortcuts show. The tag list's counts and its sort by
  entry count follow it: for one kind, `useTagCounts` counts each tag's
  live entries of that kind from the junctions in IndexedDB, in one query
  whose answer names its kind and session; for every kind, the tags'
  `entry_count` stands. `lib/data/tagListing.ts` makes the list from them
  (`unread`, `listed`, or the session's last list `kept` while a kind's
  counts are read), so it never sorts, counts or opens its first tag by
  another kind's counts or unread ones. Counted locally, a kind's counts
  grow with a first collection load, page by page, as its junctions are
  stored.
- **Reuses**: every copy of a snippet (its copy icon, a click on its body,
  its menu's Copy, Enter in the list: `copyEntry`) is a reuse
  (`reuseEntry`) only after the clipboard accepts it. Failed clipboard
  writes count nothing and show no success. Feedback belongs to the newest
  successful copy in the same account and a still-mounted view; a newer
  failed attempt does not suppress an older success. Counting uses the
  captured original session, even for stale feedback. Once its data identity is
  verified, a failure to count is logged without suppressing success feedback.
  Account/version capture starts before the clipboard wait without delaying the
  browser gesture. Writable copies withhold feedback if capture or verification
  fails: an unavailable identity is not proof that the original data remains
  current. No such refusal can undo text the clipboard already accepted.
  Read-only staff/public copies count nothing and do not depend on storage.
  Reuse and feedback refuse replacement data; feedback also checks session
  generation.
  The entry's `reused_count`
  goes up locally, shown beside its subject (`EntryReuseCount`), and the
  reuse is queued with a client id of its own (`client_id`), so one retried
  after a lost answer is counted once. Its answer is the entry as counted. A
  read-only page counts nothing. A reuse leaves the entry's revision alone
  (no list sorted by it moves), so the sync never reads another device's
  reuses.
- **An entry's page** (`/:user/entries/:id`, `EntryPage.tsx`; Get Info in
  an entry's context menu, for owners and staff, never on public pages): its
  subject, body (with Copy, a reuse too; a shortcut's keys, without), tags,
  visibility, reuse count,
  dates, size and id, and its reuse history, newest first. It reads one page
  from the API (`SyncEngine.entryReuses`): the queue is sent first, then the
  entry is refreshed for its count on page 1, then the requested page of
  `GET /entry_reuses?filter[text_entry.id]=`. History is not stored. Owners
  see reuses; staff the count only; public pages neither. The shared
  `DetailPage` provides a responsive layout and a labeled back link to the
  list or history the entry was opened from (`entryReturnPath`), falling
  back to the user's page. Its data syncs with `useCollectionSync`; an entry
  not found during the first load is still loading (`useEntry`).
- **Analytics** (`/:user/activity/analytics`, `AnalyticsPage.tsx`): View >
  Analytics opens the owner's private grayscale charts. Entry creation, tag
  creation, tagging and reuse have separate slices, with inclusive UTC date
  bounds (up to ten years), an All time preset without a lower date bound,
  a tag filter and day/week/month buckets. All time defaults to monthly
  buckets through today; choosing a From date returns to a custom range.
  Very long charts combine adjacent periods into at most 3661 bars, retaining
  every event and labeling the combined ranges in tooltips and the table. Weeks
  start Monday; empty periods are filled in the chart. Rankings show ten tags
  and entries; tag bars filter and entry bars open details. Filters are kept
  in the URL, including when returning from an entry. The exact chart
  values are available as a table. `readAnalytics` flushes queued writes,
  reads `GET /user/analytics` with the bound account and data version, and
  refuses stale answers. Filter changes abort the previous read; version
  changes clear the charts. Refresh and reconnect reload totals. Only live
  data is counted: tag assignments use their original creation dates, and
  entry creation/reuse attribution uses current tags, not historical tags.
- **All reuses** (`/:user/activity/reuses`, `ReusesPage.tsx`): View > All
  reuses, or an entry's history link, opens the owner's private history
  across all entries. Guests and other users (staff included) are redirected
  without reading it. `SyncEngine.entryReuses()` omits the entry filter and
  requests `include=text_entry` so each page has its entry names, independent
  of the collection sync. `ReuseHistory` (reading with
  `entries/useReuseHistory`) fetches 50 rows at a time, loading the next
  page within 400px of the bottom of the history. It keeps Show more
  for keyboard access and browsers without IntersectionObserver, and
  deduplicates rows if concurrent copies shift numbered pages. Only one read
  runs at a time. A failed page pauses automatic loading and offers Retry
  beside the retained rows. Refresh, reconnect and a changed entry count read
  only the first page. There is no automatic full-history polling. Version changes
  clear the old history, and initial reads wait for a known data version.
  Missing or deleted entries retain their reuse row with an unavailable
  label. Entry links remember the master history as their return path. Tags
  named `activity` or `reuses` remain ordinary tag routes.
- **The queue** (`flushOutbox`, run by the sync engine's `flush`, under the
  same lock as the syncs): writes go in order, each naming when it was made
  (`Client-Updated`, api-shared's `CLIENT_UPDATED_HEADER`: the API keeps the
  newer of two writes to a row, last writer wins by edit time), itself
  (`Client-Write-Id`, the same on every attempt: a retry of a write made
  ahead of the API's clock counts as made when it first arrived) and the
  signed-in user (`X-Expected-User`, `EXPECTED_USER_HEADER`, on the reads
  the queue makes too; the API refuses it when the cookie is another
  user's: 409 `user_mismatch`, `UserMismatchError`, and the tab leaves the
  session). Each answer is the
  row as the API holds it, stored in place of the local one (`force`). A
  write that fails for a reason that can pass (offline, a 5xx) stops the
  flush and is retried; one the API refuses (a 400 or 404) is dropped, with
  the writes that needed a row it would have made, and the rows are put
  back as the API holds them (`getTag`, `getEntry`, `getJunction`).
- **When the data syncs**: `src/lib/data/useSync.ts`. The entries page
  flushes the queue, then syncs the collection, when it opens, when it comes
  back into view or online, and every half minute while in view
  (`useCollectionSync`); the tag shown syncs on its own
  whenever it is not synced through the revision the database holds, and
  every half minute while not (`useTagSync`). A sync that finds the API
  answering for another user leaves the session (`leaveForeignSession`):
  it takes up the sign-in another tab saved since, or signs out. When
  another tab deletes
  the database (a sign-out there), `useSession` renders again with the next
  session.
- **The sync**: `src/lib/sync/sync.ts`, keyset reads (`page[after]`,
  api-shared's `cursor.ts`) from the stored cursors, one sync at a time (a Web
  Lock across tabs), so each response is stored in the order it was read.
  `syncAll` reads the tags, then the entries with their junctions, after the
  master cursors `tags` and `entries` (from the start on a fresh sign-in),
  storing each page with its cursor in one transaction, so a sync resumes where
  one stopped. Pages hold 100 rows (`SYNC_PAGE_SIZE`), the API's maximum (its
  default is 50). On a first collection load, `getEntryCount` reads the numbered
  list's count with a one-row request, including deleted rows just like the
  cursor reads. The entry cursor's `initialLoad` (`src/lib/sync/initialLoad.ts`)
  keeps the completed page count, total and completion flag with each page;
  `InitialLoadProgress` shows the current page and a bar until loading finishes,
  or an interruption with a retry. A failed count uses an indeterminate bar and
  still loads all pages. Older cursors without this marker continue syncing
  without a first-load indicator. When the entries are read to the end, every
  tag gets a cursor of its own (`tag:<id>`: the newest junction revision when
  the sync began, and the tag's revision). `syncTag` reads one tag's junctions
  (`GET /tags_entries?filter[tag.id]=`, deleted ones too: entries that left it)
  after its cursor, from the start without one; a tag sync asked for while the
  collection syncs runs between two of its pages. A tag is synced while its
  cursor holds its revision (`isTagSynced`). Each sync first checks the API
  reads the owner's data (`SyncApi.getOwner`: `GET /user/` for the signed-in
  user's own, the admin API's user for another's), and refuses a page with
  anyone else's rows (a stale tab after someone else signed in).
- **What a sync stores**: `src/lib/sync/store.ts`: each resource unless a
  write to it is still queued (the user's write stands until it reaches the
  API), or the database holds a newer revision of it (revisions compare
  within a table); an entry stored decides its junctions (its
  `text_entry_to_tag` lists all of them not deleted, so the ones it leaves
  out are deleted, but for a tagging still queued), and an older copy of an
  entry leaves them alone; at the same revision, a deleted copy stays
  deleted (a delete worked out from an entry's listing). A device's own
  write comes back from a sync at the revision its answer stored, and
  changes nothing: no cursor ever moves on a write's answer.
- **Signing out when the session is gone**: `fetchWithAuth`
  (`src/lib/api/fetchWithAuth.ts`) calls `handleUnauthorized`
  (`src/lib/auth/authUtils.ts`) on a 401, and on a 403 whose first JSON:API
  error `code` (`src/lib/api/errorDocument.ts`) is `not_authenticated` or
  `authentication_failed` or that has no code; other 403s (`permission_denied`,
  `origin_not_allowed`) keep the session, and so does any OK response, whatever
  its body. `appState.ts` registers the handler: `resetApplicationState`, when
  the request was sent as the user still signed in (a late answer to a session
  the tab has left changes nothing). `authUtils` must not import the store: the
  store imports the sync, which imports the API client, so that would be an
  import cycle.
- **Data versions**: every tag, entry, tagging and reuse belongs to one of
  the user's data versions, and their reads and writes are of the active
  one (the API's `data_version`). `src/lib/sync/dataVersion.ts` holds which
  version an owner's rows here are of (`VERSION_KEY`, in `cursors`). Every
  sync reads the active one first (`bindToApi`) and asks for its pages of
  it (`X-Data-Version`, `apiClient.forVersion`, `SyncApi.atVersion`), so
  no page of one is stored among another's rows (nor a page or a write's
  answer once the copy holds another: `assertHeld`); every queued write
  records the version it was made against (`OutboxRow.version`) and names
  it, as the API requires of a write (a 400 otherwise). When another
  version is active (a restore or a switch, on any device), the owner's
  rows, cursors (but the account's) and queued writes go (`adoptVersion`,
  in turn with the syncs when made active here: `SyncEngine.adopt`) and the
  sync reads the active one from the start; so do rows read with no version
  held, which are of none known. Data never read keeps what was made here,
  and the writes queued before any version was held take the first read. A
  request naming a version no longer active is a 409
  (`DataVersionChangedError`): the engine takes up the active version and
  syncs again, and a flush drops the queue of the old one. A version that
  is not active never changes, so rows held of the active one stay right.
- **Backups**: `src/lib/data/backup.ts`, api-shared's `backupSchema`
  (every tag, entry, tagging and reuse not deleted in one data version,
  with its id). Each action sends the queue (`flush`) first, then acts as
  the user and the account their data is bound to (`forAccount`), as the
  queue's writes do.
  - File > Export Backup (`ExportBackup.tsx`) saves the API's backup of the
    active version (`GET /user/backup`) as
    `commandsnippets-backup-<username>-<YYYY-MM-DD>.json`; a backup of any
    other account is refused (`BackupAccountError`).
  - File > Restore Backup (`RestoreBackup.tsx`, `RestoreBackupDialog.tsx`) reads
    a backup file (any account's: data moves between accounts) and checks it
    (`readBackupFile`), then warns: the backup becomes the user's data on every
    device, as a new version, the current data kept as the version before, and
    changes not yet sent from other devices are discarded. The warning is for
    the user who chose the file, and the account their data is bound to and the
    version it is held at then (`restoreTarget`): another signing in meanwhile
    closes it, and data bound to another account since is not restored
    (`BackupAccountError`). Only the confirmation sends it (`POST
    /user/restore`, over the version warned about: another made active since,
    though a sync here took it up, is a 409); this copy then takes up the new
    version and syncs it. The API's reason for refusing a backup is shown
    (`ApiRequestError.detail`).
    `restoreBackupFlow.ts` owns the pure `transitionRestoreBackup`: closed,
    reading, invalid, confirm, restoring, done or failed. File preparation
    carries its username and request number. Selecting another file, reopening
    the picker, closing or changing user invalidates a pending read; cleaned-up
    effects cannot publish its warning or error. Confirmed restores cannot be
    cancelled. The dialog's retained view exists only for its close animation.
  - File > Data Versions (`DataVersions.tsx`, `DataVersionsDialog.tsx`)
    lists the versions, newest first, with their origin and counts; one not
    active can be made active (after a warning; `activateVersion`, which
    then takes it up here) or deleted (after another), and any exported
    (`-v<N>` in the file name for one not active).
  - When the queue cannot be sent or the API fails, nothing is saved,
    restored or switched, and a dialog says so. Another user's page offers
    none of them (they would read as that user's data).

## Timings (the HUD)

While the `hud` feature flag is on (everywhere but production by default), the
app times its work for the HUD's Analytics tab (`src/lib/metrics/timings.ts`, in
memory: the latest 2000 timings and 20 interactions; with the flag off, as in
production, it records nothing, copies no response body, and has no HUD). A
change of the signed-in user clears them (`appState.ts`), as it does the user's
data, since interactions name tags; work begun before a clear is not recorded
when it ends.

- **What is timed**, by kind: `network`, every `fetchApi` (method and
  path, ids as `:id`; to the end of the body, read from a clone, with status
  and size); `idb`, the lists' live queries (`lib/data/hooks.ts`, by hook
  name), the sync's page stores, `isTagSynced` and `bindOwner`, and the
  user's writes (`timed`); `render`, `EntriesPage`, `TagList` and `EntryList`
  (`useRenderTiming`: render start to layout effect) and every commit of the
  page but the bottom bar (`<Profiler onRender={recordCommit}>` in
  `EntriesPage.tsx`; the HUD is left out, or showing timings would time
  itself). Staging builds alias `react-dom/client` to `react-dom/profiling`
  (`vite.config.ts`), since Profilers do nothing in React's production build.
- **Interactions**: a tag click (or Enter in the tag list, or All/Untagged
  Entries) calls `beginInteraction`; `EntryList` calls `listShown`
  (`useShownEntries`) once it renders the list asked for with its own rows (the
  list hooks name what their rows are of: a live query answers with the last
  rows until it reads the next), and the interaction ends at the next paint,
  unless another has begun or another list is shown by then. Its timings
  (`timingsOf`) are those from the click to the paint, and the work that follows
  on until the app idles 100 ms.
- **The tab** (`src/components/bottomBar/analytics/`): the interaction's
  click-to-paint time, how long each kind was busy before the paint, and a
  waterfall of its timings; then every timing in a window (log-scale
  scatter) and a table by name (count, p50, p95, max, total). The expanded
  HUD fills the window but for a 16px margin.

## Feature flags

Features that are not on everywhere are gated by a feature flag, never by an
inline check of the environment (`environment !== 'production'`).

- **The registry**: `src/lib/featureFlags/flags.ts` names every flag
  (`FEATURE_FLAG_NAMES`) and the environments it is on in by default
  (`FEATURE_FLAGS`): `hud` (the HUD and its timings), `languageSwitcher` and
  `userProfileMenu`, each on in development, test and staging and off in
  production.
- **Reading a flag**: `useFeatureFlag(flag)` in components (renders again
  when its override changes) and `isFeatureEnabled(flag)` elsewhere
  (`src/lib/featureFlags/featureFlags.ts`). Both read the environment at each
  call, so specs that spy on `environment` still apply.
- **Overrides**: outside production, Debug > Feature Flags
  (`src/menu/debug/menuItems/FeatureFlagsDialog.tsx`) turns a flag on or off
  on this device, saved to localStorage per environment
  (`commandsnippets-<environment>-feature-flags`) and shared by every tab;
  Reset to Defaults clears them. Production has no Debug menu
  (`canOverrideFeatureFlags`), ignores any saved override and always uses
  the defaults. `resetApp()` clears overrides after each test.
- **Adding a flag**: add it to `FEATURE_FLAG_NAMES` and `FEATURE_FLAGS`, name
  it in `featureFlagNameKeys` and the `menu` translations (en, es), and gate
  the feature with it. To ship a feature everywhere, remove its flag and its
  checks rather than leaving a flag on in every environment.

## API

The API's contract is `@commandsnippets/api-shared` (`packages/api-shared`, a
workspace dependency; see the README's "The API contract"): zod schemas for
every request and response document, the error `CODES`, and the types
inferred from them. Take anything that crosses the wire from it rather than
writing its type by hand.

- `src/lib/api/apiClient.ts` - the JSON:API client for tags, entries and
  auth. Every request sends the auth cookie (`credentials: 'include'`), its
  body is api-shared's request document (`TagCreateDocument`, ...), and every
  response the client returns is parsed with its endpoint's document schema
  (`tagListDocumentSchema`, ...). The calls that return nothing (the logins,
  deletes and reorders) leave the body unread.
- **A response that breaks the contract** (OK, but not JSON or not a document
  its schema accepts) throws `InvalidResponseError`
  (`src/lib/api/parseResponse.ts`): `<failure>: invalid response (<path>:
  <issue>; ...)`, naming paths and types, never values. The call fails like
  any failed request: its caller logs it, nothing from the body reaches the
  store (a sync parses every page before it stores any), and the user stays
  signed in (only the rule below signs out).
- `src/lib/api/adminApi.ts` - the staff-only admin API, which handles its own
  401/403 responses and parses with api-shared's schemas; a response that
  breaks the contract is an `AdminApiError` with status 0. `adminSyncApi`
  reads another user's data (read-only) for the sync.
- `src/lib/api/errorDocument.ts` - the first error's `code` and `detail` from
  an error response, each read on its own. Branch on `CODES`
  (`CODES.permissionDenied`), never on the detail.
- `src/lib/api/baseUrl.ts` - the API URL for the environment, which
  `src/lib/environment.ts` derives from the page's hostname and port.
- **Query parameters** are api-shared's too: `TagListParams`,
  `TextEntryListParams`, `AdminUserListParams`, ... (from
  `@commandsnippets/api-shared/requests`), which name each collection's
  filters, sort keys and include paths, so a parameter the API would refuse
  does not compile. `apiClient.ts` and `adminApi.ts` take them and
  `src/lib/api/searchParams.ts` writes them as a query string. The app's
  reads are the sync's keyset pages (`getTagsAfter`, `getEntriesAfter`,
  `getTagJunctionsAfter`, `getNewestJunction`).
- **Import the smaller entries** of api-shared (`/responses`, `/messages`,
  types from `/requests`) and only `zod/mini`: a runtime import of classic
  `zod` puts nearly all of it in the bundle (`__tests__/src/lib/api/zod.spec.ts`
  fails on one).

## Source layout

- **App shell** (the root of `src/`): `index.tsx` (the entry point),
  `AppRouter.tsx`, `App.tsx` (the providers), `Routes.tsx` and
  `routePaths.ts`
- **Pages**: `src/pages/`, one component per route: `EntriesPage.tsx`
  (`/:user/:tag`), `EntryPage.tsx` (`/:user/entries/:id`), `ReusesPage.tsx`
  and `AnalyticsPage.tsx` (`/:user/activity/...`), `AdminPage.tsx`
  (`/admin`) and `SignInPage.tsx` (`/` when signed out). `Routes.tsx` loads
  the admin and analytics pages with `React.lazy` (most visitors never open
  them), as `HudMenu` does the HUD's Analytics tab.
- **Components**: `src/components/<feature>/`: `entries/` and `tags/` (the
  lists, their context menus and styled fields, and the editors:
  `EntryNew`/`EntryEdit` render `EntryForm`, `TagNew`/`TagEdit` render
  `TagForm`), `admin/` (the admin page's tabs), `analytics/`, `auth/` (the
  GitHub and Google sign-in buttons, which are also the OAuth callback
  routes), `bottomBar/`, `drawer/`, `dnd/` (drag handles, the React DnD item
  types, and the rows' and lists' shared drag and drop: `useSortableRow`,
  `useDraggedRows`) and `errorBoundary/`. Components shared by several
  features (`AppHeader`, `ContextMenu`, `DetailPage`, `LanguageSwitcher`,
  `SimpleDialog`, `UserProfileCircle`) sit at the root of `src/components/`.
  `admin/useAdminList` loads a page of an admin list (users, audit log,
  logins).
- **Menu bar**: `src/menu/MenuBar.tsx` renders its buttons from a table
  (`MENUS`: each menu's button and drop-down ids) with `MenuBarButton`, and
  keeps which one is open; each menu is in `src/menu/<name>/` (most with
  their items in `menuItems/`). The Tags and Entries menus list their sorts
  as data rendered by `src/menu/SortMenuItem.tsx`; `DialogMenuItem` is an
  item that opens a dialog (Help > About, Debug > Feature Flags).
  `src/menu/StyledMenu.tsx` and `StyledMenuItem.tsx` are the menus' shared
  drop-down and item (the context menus use the item too)
- **Hooks**: `src/hooks/`, among them `useContextMenu` (where a context menu
  was opened, for `ContextMenu`), `useEditFieldCycle` (Tab through an
  editor's fields), `useDocumentKeydown` (a keydown listener on the page,
  calling the latest render's handler), `useListKeyboard` (the arrow keys
  and Enter in the tag and entry lists, in their app mode, leaving a key
  another listener handled) and `useErrorStore` (the errors the error
  boundary caught, which the HUD's Logs tab lists; `recordError` is the
  boundary's `onError`)
- **Shared styling**: `src/styled/` holds small styled components used across
  features; `src/theme/` the MUI themes, the theme provider, the global
  styles and the shared `sx` objects (`sx.ts`). Outlined buttons take their
  grays from the themes (`MuiButton`'s `outlined` override), whatever their
  `color`: give them no `sx` for it. The app is grayscale: the
  themes make every palette color gray (primary, secondary and the status
  colors), and `__tests__/src/theme/themes.spec.ts` fails on a color with a
  hue in the themes or hard-coded in `src/`, `public/`, `index.html`, the
  brand sources (`../../assets/brand/`) or `../../agent-tool.json`
- **Non-UI code**: `src/lib/` (the API clients, auth, the app state
  (`state/`), the Dexie database (`db/`), its sync (`sync/`), what the UI
  reads and writes (`data/`), the router (`router/`), and helpers),
  `src/i18n/` and `src/msw/`
- **Layering**: `src/lib/` never imports `components/`, `pages/`, `menu/` or
  `hooks/`. The UI (those folders and the app shell) reaches IndexedDB only
  through `lib/data/` (`keyOfRow` is in `lib/data/rowKey.ts`), never
  `lib/db/`: `biome.json` overrides' `noRestrictedImports` refuse both
  (Biome does not merge override options, so each repeats the MUI icon rule).
  `lib/sync/` takes the API errors from `lib/api/errors.ts`, never from a
  client module, since `apiClient` imports the sync's reads. Biome's
  `noImportCycles` (`ignoreTypes: false`, in the root `biome.json`) fails
  `bun run lint` on any import cycle, type-only imports included
- **Routes**: `src/Routes.tsx`; the first path segment is a username
  (`/:user/:tag`, `/:user/entries/:id`)
- **Libraries**: Material UI, Emotion (styled components), React DnD
  (reordering), i18next (`src/i18n/`)

## Editor lifetimes and keyboard ownership

Editor completion has two owners. Only the still-mounted editor may close
its own form; pending writes are not cancelled by closing it. A persisted
selected-tag rename also corrects its URL, even after Cancel or Escape, but
only when the original path/query, session generation, username, bound
account and stored renamed tag still match. `lib/data/tagRename.ts` captures
the bound account and held data version at Save, without exposing IndexedDB
to UI components. `renameTag` rechecks that snapshot inside its write
transaction, before changing the row or queuing a write. Its follow-up read
checks the account, known version and current row, including ID remaps. A
blank user relationship on a first-local tag is only a placeholder, not an
account identity. Unknown initial versions permit first adoption, as other
local writes do; known version replacement refuses the old write. First account
binding is deliberately different: an unknown account cannot identify the
eventual owner, so a raced binding refuses the old attempt without losing the
retained row. A new Save captures the now-known account. A rename accepts only
one Save at a time, including its follow-up; failure releases that guard.
A failed or ineligible follow-up read skips only route correction: the
successful write closes its still-mounted editor before that read, even if
the session has since ended. A replacement draft stays open and remains saveable.

All four editors share `hooks/useSaveError.ts`'s `SaveState` and pure
`transitionSave`: `ready`, `saving`, or `failed` with its error. A synchronous
ref mirror refuses a second start before React renders the busy state; the
write begins immediately so identity capture still belongs to that Save.
Fields are read-only and Save is disabled while saving; Cancel remains usable,
as does Escape in tag forms. Field cycling skips disabled controls. A failed
write unlocks the retained draft for correction and retry. A post-persistence
callback failure is logged separately, never presented as "Not saved". The
save request tag does not replace mounted-instance or account/session guards.

Both form kinds share the pure `transitionEditorOwnership` in
`lib/state/editorOwnership.ts`. `editing` carries the active form and the other
registered forms in focus/open order; `released` carries the explicitly chosen
list mode and any still-mounted forms. Open/focus claims ownership, close removes
only that instance, and release yields to list navigation. Closing the active
form restores its most recently focused survivor or, if none remains, that
kind's list mode. Release retains mounted drafts rather than retiring them:
opening another editor starts an editing context whose close can resume one
of those drafts. Closing a background form never changes the current owner.
Application UI resets discard registrations, so old cleanup cannot remove a
replacement form, even if it has the same DOM id.

`hooks/useEditorOwnership.ts` registers forms in a layout effect and captures
their focus. Initial draft autofocus runs in a passive effect, after closing
menus restore focus, including rename fields. A surviving form receives focus
only when focus disappeared with the closing form, never from another control.
Escape cancels only its focused tag form, before document search shortcuts;
menu Escape and background drafts remain independent.
`useEditFieldCycle` cycles only when focus is on one of the owner's controls,
not every form sharing a global active-field value. Tab and Shift+Tab outside
those controls retain their native focus order without releasing the surviving
editor's ownership or draft. Entry and new-tag Tab
cycles, native rename Tab, and explicit pane/list navigation remain distinct.

## Routing

The app's own router, `src/lib/router/` (no React Router: its hooks render
every component that calls them on any change of the URL, `React.memo` or
not, so a tag switch rendered every tag and entry row and the whole page).

- `route.ts`: `routeOf(pathname)`, the page (`admin`, `githubOAuth`,
  `googleOAuth`, `user`, `entry`, `root`, `none`), a user's page's `user`
  and `tag`, and an entry's page's `user` and `entryId` (`entryPath` makes
  one). `userPath` encodes the account segment for redirects, filters and
  account links; `tagPath` encodes the username and tag for click, keyboard,
  first-tag and rename navigation. Exact `.` and `..` tags use
  `/:user/tags/~.` and `/:user/tags/~..`: native URL normalization removes
  plain or percent-encoded dot-only segments. Other tags retain their existing
  two-segment paths, including literal `~.`, `tags/~.` and `%2e` names.
  Parsing splits before decoding, so encoded slashes remain inside their
  segment and literal percent escapes are decoded once. The extension neither
  recovers old dot URLs after normalization nor fixes dot-only usernames.
  A tag named
  `entries` is still a tag (`/:user/entries`); `/:user/entries/:id` is the
  entry's page.
- `navigation.ts`: the URL as an external store. Read it through a selector
  that returns a value, never an object: `useRoute(route => route.page)`,
  `useRouteParam('user' | 'tag' | 'entryId')`, `useSearchParam('entries')`. A component
  renders again only when what it selects changes, so select the least it
  needs (whose page, not which tag; `route.tag !== undefined`, not the tag).
  Event handlers and effects read it without subscribing (`currentRoute()`)
  and change it with `navigate(to, {replace})`, a function, not a hook.
- `Router.tsx`: `Router` (the browser's history, or a test's memory history
  from the `history` package: `TestAppRouter`), `Navigate` (a route that
  sends elsewhere) and `Link` (for MUI's `component` prop).

## Rendering long lists

A tag switch mounts a list's rows, and the tag list holds every tag, so
per-row work multiplies (the HUD's Analytics tab times it).

- Rows (`Tag`, `Entry`) are `React.memo`, and render again only for what
  they show: narrow store selectors (`useAppState(state => state.x === id)`),
  route values (`useRouteParam`), stable callbacks.
- A row's context menu (`ContextMenu`) is rendered only while it is open
  (MUI's `keepMounted` off), and takes where it was opened (`mouse`, from the
  row's `useContextMenu`) and `onClose` from the row: never a copy of a prop
  in state, set again by an effect, which renders every row a second time
  after it mounts.
- A list's callbacks for its rows stay the same across renders: what they
  need of the list they read through a ref (`TagList`'s `useHighlightedTag`),
  not a new closure. A live query reads every row afresh after any write, so the
  entry list keeps the object of each row the read left unchanged
  (`keepUnchanged`, `entries/unchangedRows.ts`), and only the rows a write
  changed render again.
- `EntryList` reads its rows with `entries/useShownEntries`, renders each
  with `EntryRow`, and from `VIRTUALIZE_FROM` rows only those in view
  (`entries/useVirtualRows`).
- What a row needs of its data comes from its props (the tag's
  `is_public`), not a live query of its own: one query per row is one
  IndexedDB transaction per row.

## Top-level routes

- A new top-level route in `src/routePaths.ts` must be a reserved username in
  the API too (usernames are the first path segment): see backend-v2's
  [reserved usernames](../../backend-v2/README.md#access-and-auth);
  `__tests__/src/routePaths.spec.ts` checks it
- `/admin` uses `components/admin/useStaffAccess.ts`: idle, checking, staff,
  forbidden, error or expired, with one pure `transitionStaffAccess`. Initial
  checks and retries enter the same cleaned-up effect; user/request tags reject
  stale completions and retained forbidden callbacks. Accepted staff-flag and
  session-reset effects also check the live user and publish before paint.
  Idle and expired states keep the loading view until navigation takes over.
  The selected tab (with the Logins tab's account, set by a user's View
  logins) is an independent display preference, not part of access checking.

## Testing Setup

- **Mock Service Worker (MSW)**: `src/msw/` mocks the API in the browser. Only
  test mode (`bun run server-test`) starts it, from `src/index.tsx`; see
  `src/msw/README.md`. The service worker is `public/mockServiceWorker.js`.
- **Mocks follow the API contract**: the MSW handlers, `__tests__/util/msw.ts`
  and the fixtures in `test/mocks/` answer as the API does, and
  `__tests__/src/msw/contract.spec.ts` parses every response with
  api-shared's schemas (losing nothing), failing on drift or on a handler it
  does not check. Type mock documents with api-shared's types, and build their
  pagination, timestamps and error documents with `src/msw/documents.ts`.
  The handlers of `POST /entries`, `POST /entry_reuses`, the `PATCH`es and
  `/tags_entries` parse the
  request document as the API does (`src/msw/requests.ts`) and keep the mock
  state as its database would (revisions, counters, junctions: deletes are
  soft, and untagging keeps the junction for the junction list; reorders
  move rows as django-ordered-model does, so the fixtures' ranks are
  distinct);
  `__tests__/src/msw/handlers.spec.ts` (with `junctionHandlers.spec.ts` and
  `backupHandlers.spec.ts`) checks them. `handlers.ts` assembles
  one route module per resource (`src/msw/routes/`) over `state.ts`, whose
  `let` bindings change only through its setters (`src/msw/README.md`).
  Keyset pages (`page[after]`, `src/msw/keyset.ts`) of `/tags`, `/entries` and
  `/tags_entries` answer as the API does. The mock's data: four tags, entries
  1 and 2 in tag 1, and entry 3 in no tag.
- **Vitest**: specs in `__tests__/`, in jsdom. `__tests__/setup.ts` loads the
  jest-dom matchers and stubs `scrollIntoView`; `vite.config.ts` also loads
  `fake-indexeddb/auto`, and undoes every spy (`vi.spyOn`) and stubbed global
  (`vi.stubGlobal`) before each test (`restoreMocks`, `unstubGlobals`;
  `setup.ts` first unmounts React trees, then undoes mocks/globals, then resets
  app state and deletes test databases). Vitest runs `afterEach` hooks in
  reverse registration order, so shared teardown must explicitly unmount
  before resetting subscribed stores rather than rely on RTL auto-cleanup.
  Specs must finish their own started async work, including a destination
  page's sync after navigation: unmounting does not join an in-flight sync.
  Register a file's drain after `serveMockApi()` so it runs before MSW removes
  per-test handlers. `__tests__/util/observeSyncWork.ts` joins successful work
  on the actual private or public session; it starts no replacement sync.
  Copies, saves and logout need their own completion promises too: clipboard
  acceptance or a closed menu does not prove their writes or cleanup finished.
  Keep interruption observers scenario-owned, with exact rejected promises and
  visible error assertions (see `observeSignOutWork.ts`), not global drains.
  Global spies can alter existing bound-method mocks; observing rejection with
  a spy or `allSettled` can also hide an unhandled rejection. Await and assert
  intentional cookie/logout interruptions rather than postponing logout or
  suppressing the resulting database error to obtain silent test output.
  `silent: false` keeps passing-test diagnostics visible even with Vitest's
  agent-mode minimal reporter; absence of logs with implicit reporting is not
  evidence of warning-free execution. Unit specs mock the API with `msw/node`
  (`__tests__/util/msw.ts`). The specs are in three places:
  - `__tests__/src/` mirrors `src/`: the spec for `src/pages/AdminPage.tsx` is
    `__tests__/src/pages/AdminPage.spec.tsx`
  - `__tests__/integration/` renders the whole app (`renderAppAt`) to test a
    behavior across modules, such as reordering or signing out when the
    session is gone
  - `__tests__/infra/` checks the hosting and the build: `hosting.spec.ts`
    builds both release modes, serves them with `wrangler dev`, and launches
    headless Chrome to verify startup and reloads (including PWA control).
    Its browser resolves the app hostnames to the local server and blocks
    other hosts; it never contacts the deployed app or API.
    `wranglerConfig.spec.ts` checks `wrangler.jsonc`, and `compile.spec.ts`
    runs `bun run compile` in a copy of the package across a type change and
    a dependency upgrade
  - Shared unit helpers live in `__tests__/util/`:
    - Session, router, and DOM helpers: `signIn.ts` (`signIn()`, `resetApp()`,
      `store`), `assignLoggedInCookie.ts`, `TestAppRouter.tsx`
      (`renderAppAt(route)`), `environment.ts` (`stubEnvironment(name)`),
      `rows.ts`, `dragReorder.ts`, `intersectionObserver.ts`, and
      `captureDownloads.ts`
    - Mock API and client helpers: `msw.ts` (`serveMockApi()`, `server`,
      `resetMockApi`, `offlineForWrites`, `dropNextPostResponse`,
      `recordRequests`), `documents.ts`, `apiClientMethods.ts`,
      `handlerHarness.ts`, and `restoreElsewhere.ts`
    - IndexedDB fixtures, writes, and async drains: `storeFixtures.ts` (`tag`,
      `entry`, `junction`, `own`, `rowKey`, `seed`), `writesHarness.ts`,
      `mockResult.ts`, `observeSyncWork.ts`, and `observeSignOutWork.ts`
- **WebdriverIO**: specs in `test/specs/`, run in Chrome only
  (`test/wdio.shared.conf.ts`, `test/wdio.headless.conf.ts`), with a page
  object in `test/pageobjects/` (`BasePage.signIn(path, {entries})` and
  `BasePage.open()`) and response fixtures in `test/mocks/`. The harness resets
  MSW and `browser.currentTestErrors` after every test; use
  `browser.toBeRequestedTimes` / `toBeRequestedAtLeastTimes` to wait for sync
  request counts and `browser.waitUntil()` for other async conditions.
- **Build**: Vite 8 with vite-plugin-pwa; TypeScript project references
  (`src/`, `test/`, `__tests__/`) compile into `.ts-out`.
