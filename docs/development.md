# Development and source installations

Install Node.js 24.13+ and Vite+. Vite+ uses npm and the committed package lock. The npm prepare hook applies
dependency patches and syncs SvelteKit during installation.

```sh
git clone https://github.com/colecrouter/perilune.git
cd perilune
vp install
vp run dev
```

Open <http://localhost:4181>. The default is a simulator; no printer is controlled.
In another terminal in the checkout, run `node scripts/auth.mjs setup` to generate
an owner enrollment token. Development reads exported process environment, not
Compose’s `.env` file. Never share its database with an existing production app.

```sh
vp run build
PERILUNE_ORIGIN=http://localhost:3000 vp run start
```

For a source-built container, use `cp .env.example .env` and
`docker compose up -d --build`. This retains the source Compose volume convention;
it does not switch to the published install bundle’s volumes. Stop the server,
back up data and secrets, fetch the intended tag, run `vp install --frozen-lockfile`
and build before restarting. A custom deployment should preserve its existing
paths, private environment and rollback procedure.

[Contribution guidelines](../CONTRIBUTING.md) describe validation, independent
review, docs, privacy and attended printer testing. [Architecture](architecture.md)
records implemented behavior and outstanding milestones.

## Toolchain (unreleased)

Run `vp run validate` for automated checks and the app build. Run
`vp run test:simulator` separately for production simulator coverage. Vite+ runs TSRS for
TypeScript checks and rsvelte for Svelte type checking, linting, and formatting.
All rsvelte lint categories report findings. Correctness errors fail validation.
Effect warnings remain visible during type checking. Use `vp run check:watch`
for continuous TypeScript checks and the rsvelte editor extension for live Svelte
diagnostics.

The Node adapter bundles the editor, fonts, Svelte UI libraries, and patched push
sender. Their packages are installed at build time. The server output still
imports the auth and passkey packages, Effect, SQLite and ORM packages, telemetry,
Nodemailer, and D3 scales and shapes from `node_modules`. npm may also retain
optional peers of runtime packages when those peers are present in the lockfile.

## Reviewing workflows (unreleased)

Start with the [browser testing guide](browser-testing.md). Run `vp run storybook`
for [isolated visual scenarios](scenarios.md), then `vp run build` and
`vp run test:e2e` for [operator journeys](../e2e/README.md). Both use synthetic
data and run without access to a real printer. The [remote function guide](frontend-remote-functions.md)
describes how to choose a request executor for new server work.

## Layout state fixtures

Run `vp run storybook` and open **Components → Layout State Gallery** to exercise
synthetic ready, loading, pending, success, error and reconnect states without a
running app server or owner login. It sends no physical/configuration commands
and is not shipped in the application routes. See
[layout conventions](layout-stability.md) for the shared components and
desktop/phone measurement checks.

The preferences ORM pilot uses the existing Effect SQLite client and migrator.
See [persistence.md](persistence.md) before adding another migrated store; native
transaction context and authentication reservations are part of its contract.

### Push sender patch (unreleased)

`web-push-browser@1.4.2` is pinned and patched before the production build. The adapter bundles that
patched code into the server output. The patch adds HTTPS/mailto VAPID subject passthrough, AbortSignal and
manual redirects, and fixes the 4096-byte AES128GCM record-size field to network byte
order. Remove individual hunks only after an upstream release contains equivalent
behavior and the transport regressions pass. No Node package internals are imported
through unsupported export paths. The adapter keeps the existing raw VAPID private
scalar rather than adopting the library's PKCS8 serialization.

Run `vp test run src/lib/server/push-transport.test.ts
src/lib/server/notification-service.test.ts` for protocol/ownership coverage. The
wire decoder uses Node crypto independently of the replacement's encryption code;
see [RFC 8188](https://www.rfc-editor.org/rfc/rfc8188.html) and
[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291.html). Use synthetic subscriptions
only in automation; real-device notification acceptance remains separate.

### Enhanced navigation and live-query ownership (unreleased)

The root reload override is removed. Internal anchors normally use SvelteKit
navigation; authentication boundaries and explicit receipt reloads retain document
navigation. Account selection remains URL-driven and server-rendered, with history,
refresh and JavaScript-disabled coverage. Pending preference writes preserve the
clicked destination and inherited reset/history/reload options.

`liveQuery` is a read-through compatibility facade for live remote functions.
Retaining the first framework proxy in its creator's component context can form a
cycle through Kit 3's shared resource, preventing stream release after navigation.
The facade keeps the factory rather than that proxy; it preserves property getter,
method receiver, thenable and async-iterator behavior. Framework caching and effect
leases remain authoritative. Remove this workaround only after an upstream fix and
production navigation/shared-consumer/reconnect regressions pass. Do not replace it
with a new connection or polling loop.
