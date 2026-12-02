# ADR-0013: App versions — background updates, local migrations, and a server window

- **Status:** Accepted
- **Date:** 2026-12-01
- **Resolves:** devices that come back after weeks offline with an old build, old local data and queued changes in an old format; how a new build reaches an installed app; deploys, rollbacks and albums shared between different builds
- **Changes requirements:** adds REQ-102 to REQ-106
- **Amends:** [ADR-0005](0005-toolchain-and-deployment.md) (a deploy updates the functions before the site; fixes roll forward)

## Context

The app is a PWA. Its service worker caches the shell under the build's version, and a new worker caches the next shell (`crates/client/sw.js`). Until now:

- A new worker waits until every window of the app is closed, and nothing tells the user an update exists. An installed app can stay open for days.
- Nothing migrates the data in IndexedDB, and nothing versions the API.
- One CloudFormation update uploads the site and updates the functions, and nothing orders the two (`infra/lib/travel-records-stack.ts`).

Take a phone that was offline for five weeks while three builds shipped, one of them changing the push format:

1. The phone comes online still running its old build, because the new one only starts after a restart. It pushes old-format changes to the new server, which either rejects them, so the client retries forever (REQ-028), or misreads them.
2. When the new build starts, IndexedDB and the queued changes are still in the old layout. For a guest, that data exists nowhere else (ADR-0002).

More facts:

- Members of one album or travel run different builds, so records written by a newer build reach older ones.
- A browser refuses to open an IndexedDB database with a version older than the one it holds. A build that upgraded the database can't be followed by an older build.
- Pushes carry only the fields the user changed (ADR-0004), so an old client never writes a field it doesn't know.
- The server already decides what each person may see. Public pages show only approved items, and removed items leave nothing behind (ADR-0011, ADR-0012).
- The shell is small today, but it will grow to a WASM bundle a device must download over whatever connection it has.

Decision drivers, in priority order:

1. No version change ever loses local data or a queued change, however long a device was offline.
2. The app keeps working with local data whatever its version (REQ-020).
3. Updates never interrupt the user.
4. Devices coming back from weeks of travel sync before they have to download anything new.
5. Compatibility code on the server stays bounded.

## Decision

The device keeps compatibility for as long as it holds old data; the server keeps it for a fixed window.

### 1. Three version numbers

| Version | What it is | Changes when |
|---|---|---|
| **Build** | the hash of the shell's files, which `build/precache.mjs` already computes | every client build |
| **Protocol** | an integer in `shared` | the API changes in a way an older client or server can't handle; additions such as a new optional field or a new endpoint don't raise it |
| **Local schema** | the IndexedDB database version | the layout of the data on the device changes |

### 2. The server accepts older protocols for a window

- Every API request carries the client's protocol version and build in headers.
- The server accepts its current protocol, and each older one until the **compatibility window** (90 days) has passed since a newer one reached prod.
  - `shared` converts old requests and answers to and from the current ones, so the routers handle only current types.
  - Support for a protocol is removed once its window has passed.
- **Below the window:** the server answers `update required` with the oldest protocol it accepts, and applies nothing.
- **Newer than the server:** only a server rollback can cause this. The server answers `retry later`, and the client waits and retries.
- **Urgent fixes:** a change that must reach every client at once, such as a security fix, may raise the oldest accepted protocol immediately.

### 3. The client never loses data over a version

- When the server answers `update required`, or gives any answer the client doesn't recognise, the client holds the affected changes in the outbox. Nothing is dropped, and nothing is retried in a loop.
- The app keeps working with local data. It says that syncing resumes after it restarts into the new version (decision 5).
- This handling ships in the first build that has an outbox. A build can only follow rules that exist when it is built.
- Guests never sync, so they never get `update required`. Their app updates the same way.

### 4. Local data migrates forward from any earlier version

- The new build's first start runs every migration from the stored schema version to the current one. That includes the database structure, the records and the queued changes. Media files are never rewritten.
- All of it runs in IndexedDB's single upgrade transaction. If any step fails, nothing changes: the app says so and tries again at the next start, which may bring a fixed build. A failed migration can't lose a guest's content.
- Queued changes are converted to the current format, so the new build sends them with the current protocol. A device offline for months therefore still syncs: the server answers `update required`, the app restarts into the new build, converts its outbox and pushes.
- The chain of migrations is kept for good. CI keeps a saved database from every released schema version, with queued changes and a guest profile, and checks that each one migrates to the current version.
- The schema version never goes down. A bad build is fixed by a newer build, never by deploying an old one again.

### 5. Updates download in the background and start on **Restart**

- The app asks the browser to check for a new version when it opens and when it regains focus, at most once per update check interval. Browsers also check when the app is opened.
- The new worker downloads the shell file by file into its build's cache. If the download is cut off, the next attempt keeps the files already stored, which never change because their names carry hashes, and fetches only the rest.
- Once the new version is ready, the app shows a non-blocking notice: **"A new version is ready — Restart"**.
  - **Restart** activates the new worker and reloads every window of the app.
  - Without it, the new version starts the next time the app is opened with no window still running the old one.
- The app never restarts by itself. A reload could interrupt a review, a caption being typed or a sign-in.
- After `update required`, the notice says that syncing resumes after the restart, and shows the download's progress until it's ready.
- When the new build upgrades the database, windows still running the old build close their connection to it and reload, so they don't block the upgrade.

### 6. Different builds share data safely

- The client stores records as it receives them, including fields and record types it doesn't know. When it updates, the data is already there, with no resync.
- It shows content of a kind it doesn't know as "needs a newer version of the app", and doesn't let anyone edit it.
- It never writes a field it doesn't know, since pushes carry only the fields the user changed (ADR-0004).
- Anything that hides data from someone is enforced by the server, by not sending it, never by a client obeying a field. An old client may show less than a new one, never more.

### 7. The server deploys first and changes its data in steps

- In the CDK stack, the site's upload depends on the functions, so a deploy updates the API before any client can load the new build. A new client never meets an old server, and an infrastructure test checks the order.
- Server data changes in two steps:
  1. New fields are optional, with defaults, and readers accept both shapes. Backfills run as resumable jobs, through the scope heads when devices must receive the change (ADR-0003).
  2. An old shape is removed only after the window of the last protocol that writes it has passed.
- Fixes roll forward. A server rollback inside the window still works: older clients are accepted, and newer ones get `retry later`.
- The server logs each request's protocol and build, and `/api/health` reports the protocols it accepts.

## Considered options

1. **Supporting every old protocol on the server forever,** so an old build can push its queue before updating. Rejected: the compatibility code grows without end, while the device can convert its own queue.
2. **Versioned paths** (`/api/v2/…`). Rejected: every protocol change would duplicate routes in API Gateway and in the routers. Conversions in `shared` do the same job with one set of routes.
3. **Activating a new version at once and reloading automatically.** Rejected (user decision): a reload can interrupt the user. A page still running the old shell can also fail to load its remaining files offline once its cache is gone.
4. **Starting a new version only at the next launch, with no notice,** as until now. Rejected: an installed app can stay open for days, and the user would never learn that syncing needs an update.
5. **Migrating local data lazily, as each record is read.** Rejected: every read path would handle two layouts, and queued changes must be in one format before they are sent.
6. **Clearing local data after an update and downloading it again.** Rejected: queued changes and guest content exist only on the device.
7. **A shorter window,** such as 30 days. Rejected (user decision): travellers offline for weeks would have to download the new shell over a poor connection before syncing anything.

## Consequences

- **Good:**
  - a device that was offline for any length of time keeps every change, and syncs once it runs the current build;
  - a device back within 90 days syncs first and updates afterwards;
  - updates never interrupt the user, and the user always knows when one is waiting;
  - guest content survives every update;
  - old and new builds share albums and travels safely;
  - deploys have a fixed order, and `/api/health` shows what the server accepts.
- **Bad:**
  - conversion code in `shared` for up to 90 days after each protocol change;
  - the chain of local migrations, and its test databases, grow for good;
  - a device past the window downloads the new shell before it can sync;
  - each migration must fit in one IndexedDB upgrade transaction, driven from WASM;
  - rollbacks are always new deploys.
- **Follow-ups:**
  - sync LLD: the version headers, the `update required` and `retry later` answers, and holding changes;
  - data-model LLD: the first local schema and how migrations are written and tested;
  - a UX design for the update notice;
  - the skeleton:
    - the protocol header and answers in `shared` and the server;
    - the deploy order in CDK, with its test;
    - the restart flow in `sw.js` and the client;
    - the accepted protocols in `/api/health`.

## Parameters

Initial values, to be pinned in `docs/ear.md`:

| Parameter | Initial value | Basis |
|---|---|---|
| Server compatibility window | 90 days after a newer protocol reaches prod | User decision. Travellers offline for weeks sync before updating. |
| Update check interval while the app is open | 1 hour | The browser re-fetches only `sw.js`, which is a few KB and never cached. |

## Validation spike

1. A migration of a realistic local database, with thousands of records and queued changes, runs from Rust/WASM in one IndexedDB upgrade transaction on a mid-range phone. The transaction must not commit early between asynchronous steps.
2. A service worker install cut off midway keeps the files it stored, and the next attempt fetches only the rest, in Chrome and Safari.
3. Home-screen apps on iOS and Android check for a new version when opened and when they regain focus, and run the waiting-and-restart flow.

## References

- [HLD](../hld.md) §1, §2, §4, §5, §10; [requirements](../requirements.md) REQ-005, REQ-018–REQ-023, REQ-028, REQ-102–REQ-106.
- [ADR-0002](0002-guest-identity.md) (guest content exists only on the device), [ADR-0003](0003-sync-scopes.md) (scope heads, resync), [ADR-0004](0004-conflict-versioning.md) (pushes carry only changed fields), [ADR-0005](0005-toolchain-and-deployment.md) (deploys), [ADR-0011](0011-server-enforced-approvals.md) and [ADR-0012](0012-adding-and-removing-entries.md) (the server decides what each person sees).
