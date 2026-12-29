# Browser testing and operator review (unreleased)

Choose a task an operator needs to finish. Start at the page where they would notice
the problem. For example, start on Overview with Klipper unable to load a file.
Follow the visible recovery link, find the failing option, restore the previous
file and check the result in the editor and on Overview.

## A repeatable review

1. Run `vp exec playwright install chromium` after installing dependencies.
   Use `vp run storybook` to try a [synthetic state](scenarios.md). For repeatable
   captures use `vp run build:storybook` and `vp run test:stories`.
2. Build the app with `vp run build`. Run the [production journeys](../e2e/README.md)
   with `vp run test:e2e`. To focus on one flow and retain the first run, use
   `vp run test:e2e configuration-recovery --output=test-results/before`.
3. **Open the images.** Check desktop, 390px and 320px. Inspect the first screen
   before Playwright scrolls to a control, then the rest of the page. Can you
   identify the printer state, the next action and the consequences of that action?
   Check long diagnostics, text wrapping, disabled controls, keyboard focus,
   competing banners, empty space and repeated status messages.
4. Exercise applicable failures. Drop a reply, interrupt the connection, return
   from another page or revoke access while a request is in flight. Check the
   saved bytes, retained draft or actual printer state. Count attempted writes
   even when an acknowledgment is lost. Never retry a physical operation to make
   a test pass.
5. Fix problems and rebuild. Capture the same scenario with
   `--output=test-results/after`. Include comparable images and observed results
   in the review. Separate unresolved physical or device questions from synthetic
   flows the contributor can verify. Run `vp run validate` before handoff.

All automation runs headlessly. Use temporary SQLite installations and loopback
printer or camera fixtures. Never aim a test at an existing installation. Keep
traces, screenshots and local logs out of Git. Reviewed synthetic examples can
be copied into the versioned guides.

Vitest browser components supply their own transports. Unmatched requests
return a fixture 404. SvelteKit may import a remote module to discover its
exports, so module evaluation must leave the installation database unopened
and the printer workers stopped. Use the production journeys to test the
real request hook, authentication and worker lifetime together.

## Choosing a test

| Question                                                                              | Best place to test it                                                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Can this role submit the operation? Can the worker still perform it after revocation? | Type checks for the named [request executors](frontend-remote-functions.md), service tests, denied HTTP requests |
| Does a draft survive a state update? Does focus return after closing a dialog?        | Vitest browser mode with the production component                                                                |
| Can someone understand and use a rare state on a phone?                               | Storybook with shared fixtures, headless interactions and inspection of the rendered images                      |
| Does a signed-in person finish the task across routes, reloads and reconnects?        | Playwright Test against the production build                                                                     |
| Is the wire contract intact, including non-browser clients?                           | Protocol checks at the real transport boundary                                                                   |
| Does a release preserve data?                                                         | Disposable container [installation and rollback rehearsal](releases.md)                                          |

Keep fixtures in the test harness. Add a production endpoint only for a real
transport consumer. Use visible roles and labels in a journey. Restrict deliberate
request interception to failure simulation or assertions about transport behavior.
The small Kit adapter in `scripts/smoke-remote-helper.mjs` uses the installed
compiler's private hash function and wire codec for legacy fixtures and protocol
checks. Recheck it on Kit upgrades. No built chunk scanning or fabricated
application URLs are required. New journeys use the app's own remote client.

## Production regression inventory

`node scripts/smoke-suite.mjs --check` compares smoke tasks to the four CI
groups and rejects missing or duplicate entries. Routine validation runs the
platform boot and readiness gates. The extended suites below still run in CI,
and `vp run test:production:all` runs all four groups after a local build.
To repeat a single group,
run e.g. `node scripts/smoke-suite.mjs workspaces`. The inventory below identifies
the behavior to keep as more journeys move out of those scripts.

| Group       | Vite+ task                 | Retained coverage                                                                               |
| ----------- | -------------------------- | ----------------------------------------------------------------------------------------------- |
| Platform    | `test:smoke`               | Built simulator assets, hydration, service worker and shared reconnect                          |
| Platform    | `test:smoke:live`          | Read-only Moonraker connection, telemetry, privacy and disconnect handling                      |
| Platform    | `test:smoke:camera`        | Media transport, bounded playback, quality selection, snapshots and failure states              |
| Platform    | `test:smoke:auth`          | Account, pairing, invitations, revocation, recovery, private routes and removed endpoint checks |
| Platform    | `test:smoke:account-email` | Account mail, verification and password recovery                                                |
| Platform    | `test:smoke:readiness`     | Desktop and 320px keyboard, shell fit and public recovery gate                                  |
| Calibration | `test:smoke:calibration`   | Simulator Z adjustment, competing sessions, saved and temporary outcomes                        |
| Calibration | `test:smoke:mesh-probe`    | Simulator probing, interruption and profile management                                          |
| Calibration | `test:smoke:live-mesh`     | Stateful synthetic Moonraker probing, calibration lifecycle and persistence                     |
| Workspaces  | `test:smoke:jobs`          | Upload UI, inspection, active-file protection, history, shared print controls and slicer setup  |
| Actions     | `test:smoke:console`       | Console permissions, history, pins and connectivity                                             |
| Actions     | `test:smoke:progressive`   | JavaScript-disabled forms, server-rendered review and duplicate prevention                      |
| Actions     | `test:smoke:live-actions`  | Simulated live controls, calibration, filament, emergency stop and uncertain outcomes           |

Configuration editor, read-only and recovery interactions now live in named
Playwright tests. The former extrusion smoke has been retired in favor of a
measurement, review, save and export journey. Overview, movement and authorization
journeys supplement the integration checks. Keep the old assertion until its
replacement proves the same behavior. The unreleased readiness split keeps a short desktop and 320px gate in routine
validation. The dedicated accessibility CI job runs the full theme, viewport,
and text enlargement sweep via `vp run test:accessibility` after a build.

The unreleased test split moves access, configuration and slicer protocol coverage to Node Vitest
with `vp run test:integration` after a build. Repeated viewport journeys share
one installation and capture desktop and 320px evidence. CI keeps the real-time
extrusion journey in `vp run test:e2e:slow`.

The container job runs `vp run test:production:extended` for the full platform
workflow, including uncertainty, preferences and navigation.

The camera setup check, companion probes,
Compose validation and native image rehearsals remain separate CI jobs.

CI saves Storybook evidence with the checks job and app evidence with the smoke
groups. Local defaults are `test-results/stories/` and `test-results/e2e/`.
Playwright retains traces on failure. Use `vp exec playwright show-trace`
with a local trace file to inspect the failed step. A green run still needs
a visual review.
