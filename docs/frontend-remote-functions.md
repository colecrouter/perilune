# Frontend remote functions

Application reads use server-awaited SvelteKit remote queries; mutations use
validated remote commands and explicitly refresh affected views. Initial private
application data does not load from `onMount`. Browser capability and subscription
checks still run in the browser because the server cannot inspect browser APIs.

## Choosing authority (unreleased)

Each finite operation declares what it needs as Effect services. Compose the
validated SvelteKit command or query with a named executor. For example, the
configuration module takes its operations from `configuration-application-operations.ts`.

```ts
import { command, query } from '$app/server';
import * as application from '#lib/server/configuration-application-operations.js';
import { remoteRecord } from '#lib/server/remote-input.js';
import { Owner } from '#lib/server/scopes.js';

const body = remoteRecord(2097152);
export const getConfigurationRecovery = query(Owner.handler(application.status));
export const applyConfiguration = command(body, Owner.handler(application.write));
```

| Executor        | Available operations                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Public`        | Bounded account entry, invitations, recovery and pairing. No printer access.                                                                                    |
| `Authenticated` | A current session, observation, job catalog, personal preferences and device settings. Includes viewers.                                                        |
| `Operator`      | Authenticated operations plus printer commands, job management, uploads, console actions and filament discovery. Owners can also operate.                       |
| `Owner`         | Operator capabilities plus account administration, configuration, recovery, safety review, camera setup and shared settings.                                    |
| `Slicer`        | A validated key, upload access and an optional start function for keys granted print permission. No browser session, key management or general printer control. |

`sveltekit-effect` 0.4.0 retains the projected service layers. The request
context validates identity and role on **each execution**. Use `.handler` for
one program and `.for(event)` when a transport must run multiple finite steps.
The process runtime, mutable printer state and SQL client stay behind the
composition root. Do not construct a second printer service or supply an actor
from a client payload. A long read must observe session revocation. A queued
write must revalidate its authority and safety conditions at dispatch.

The compiler checks whether the selected executor can supply the program.
The session or key still needs runtime validation. `scopes.test.ts` checks the
production service sets, incompatible programs, anonymous and insufficient
roles, and loss of authority. Import rules fence the raw auth service and the
former runtime entry point. The auth hook, process startup and live-query
adapters have separate lifetimes.

## Progressive forms and page access (unreleased)

Ordinary controls and safety confirmations use SvelteKit remote `form`
functions. `submitActionForm` and `emergencyStop` require an operator.
`submitSafetyAction` and `reviewSafety` require an owner. They replace the
`/actions` and `/safety` page actions. `/safety` still accepts an emergency stop
from pages opened before the upgrade, with the same authority and validation.

| Browser            | Accepted                              | Rejected                                                       |
| ------------------ | ------------------------------------- | -------------------------------------------------------------- |
| With JavaScript    | Receipt appears beside the control    | Message appears in place and the draft remains                 |
| Without JavaScript | Redirect to the account-bound receipt | Error page with the reason, HTTP status and no printer request |

A lost or 5xx reply is an unknown outcome. The form keeps its request ID and
stays locked. The request hook checks the origin and accepts at most 8 KiB
of URL-encoded fields for a form sent without JavaScript. Repeated fields
are rejected. Kit reports an enhanced form error inside an HTTP 200 reply.

Every printer snapshot leaves the server through `printerView`. Operators and
owners receive history and their own failure notices. Viewers receive status,
workflow progress and the reason controls are locked. Activity, Recovery and
Safety read a fresh snapshot on each navigation because their confirmations
depend on current tokens and job identity. Login, email verification and
Account take their query parameters from the URL and have no page load.

Page loads use the same executors as remote functions. Configuration requires
an owner. Console, Filament, Activity, Recovery and Safety require an operator.
Other signed-in accounts receive HTTP 403 with an explanation.

## Implemented scope

- Account access summaries, invitations, revocations, recovery verification and
  test mail use Account queries/commands. Owner-assisted reset issuance/revocation
  use commands; only nonsecret status/history enters the access query.
- Integrations and pairing approval await slicer/paired-browser summaries during
  SSR. Key creation returns its secret only from the explicit command.
- Public enrollment, invitation inspection and recovery use bounded commands.
  Fragment tokens remain browser-only and are never query/SSR inputs.
- Browser pairing uses commands, including cookie-writing redemption. Public
  entry points retain rate limiting, origin checks and fixed session expiry.
  Late pairing poll responses cannot redirect a disposed component.
- Notifications use a query for the public subscription key and commands for
  subscription status/settings/test delivery. Looking up this device's existing
  subscription necessarily follows the browser's PushManager lookup.
- Display preferences use commands. Document links wait for queued saves;
  configuration's explicit client links preserve drafts and custom confirmation
  handlers retain control. Failed saves remain retryable; unloading with unsaved
  preferences receives the browser's standard warning.
- Configuration source/backup reads, saves, application/recovery/pending review
  and snapshot exports use owner-only queries/commands backed by the existing
  process-scoped services. Initial recovery and requested pending review await
  server results; later refreshes retain UI drafts and confirmation state.
- Camera setup uses queries/commands; captures return binary data from a command.
- The bundled Klipper reference uses a remote `prerender` function.
- Jobs removal uses a command; existing server-rendered library/inspection and
  process-owned printer queries remain in place.

The request hook bounds remote wire bodies before parsing. Application schemas
and service validators enforce payload limits and role/account/session boundaries.
Configuration IDs, expiry, bounded queuing and unknown-outcome semantics stay in
services. One-time credentials and invitation links never enter query results.

Superseded internal Account/access/pairing/preferences/configuration/camera setup
routes and Jobs key/list/inspect/remove adapters were deleted. Tests exercise the
production remote protocol and assert removed internal endpoints return 404.

## Intentional transport boundaries

All nine remaining `+server.ts` files have production consumers. The regression
suite calls those same transports when it tests their contracts.

| Route                                                 | Consumer                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------- |
| `/health`                                             | Host and container liveness checks with build identity          |
| `/api/camera/[resource]`, `/api/camera/setup-preview` | Streaming media, snapshots and owner setup previews             |
| `/api/jobs/[operation]`                               | Progress-aware uploads and browser thumbnail images             |
| `/api/notifications`                                  | Account-bound service-worker notification images                |
| `/server/info`, `/server/files/roots`                 | Moonraker-compatible discovery by a slicer or signed-in browser |
| `/server/files/upload`, `/printer/print/start`        | Slicer file transfer and separately authorized print start      |

The only handwritten frontend `fetch` calls left are:

1. Fragmented MP4 camera playback, consumed incrementally by MediaSource with
   bounded buffering and cancellation.
2. Private push-notification image retrieval in the service worker, whose lifetime
   is independent of a page and its remote-query context.

URL-addressable camera streams, snapshot-only images, setup-preview images, job
thumbnails and notification images retain media endpoints for native browser
consumers. Snapshot downloads themselves use the capture command. Upload progress
retains XMLHttpRequest and its bounded upload endpoint. Better Auth's SDK retains
its authentication protocol. Public slicer endpoints retain their external
contracts. These routes are active transports, not compatibility copies of migrated
application operations.

The audit at `80ccd34` counted 21 frontend fetch sites (18 API helpers, two camera
media calls and one static reference request), plus the worker image fetch. All
application/static/snapshot-download sites are migrated; one frontend video fetch
and the independent worker fetch remain.
