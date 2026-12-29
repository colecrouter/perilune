# Visual scenarios (unreleased)

Storybook renders the actual Overview and Configuration routes with the app shell,
local fonts and synthetic printer data. It needs no owner login, database, app
server or printer. Install dependencies as in [Development](development.md), then
run `vp run storybook`. Open `http://127.0.0.1:6006` and choose a scenario.

- **Dashboard → Startup Failure** shows a failed Klipper restart. Follow **Open
  configuration recovery** to inspect the recovery options. Confirming a restore
  in this example shows the restart and the result on the next status poll.
- **Configuration → Recovery → Long Diagnostic** opens the full firmware message.
  **Startup In Editor** shows the separate Klipper report next to editor checks
  that found no syntax problems. **Restored** opens the export controls for the
  pre-restore and restored files.
  **Unknown Outcome** lets you check the saved settings before a restore.
  **External Repair** lets you inspect a replacement file and finish a manual
  review without reporting the original restart as verified.
- **Dashboard → Printing** lets you try **Customize** and inspect the layout.
  Compare **Paused**, **Reconnecting** and **Blocked** to see which actions remain
  available when the print needs attention. **Stop Review** shows a paused job
  with bed cooling deselected. Toggle either heater and check the warning before
  closing with **Keep paused**. **With Camera** uses synthetic color bars for
  preview, refresh and capture.
- **Components → Layout State Gallery** exercises synthetic Ready, Loading,
  Pending, Success, Error and Reconnect states for workflow notices, heater
  controls, reserved feedback regions and review skeletons without sending
  printer or configuration requests.

The Storybook transport keeps these interactions local. Layout changes reset when
the story reloads. Printer commands are rejected. The remaining navigation links
point to application routes and require the app. Use `vp run build` followed by
`vp run test:e2e` for real navigation and command handling against the test printer.

## Inspect rendered pages

Install Chromium once with `vp exec playwright install chromium`. After each
edit, rebuild the static catalogue before running the headless checks.

```sh
vp run build:storybook
vp run test:stories
```

Use `vp run test:stories --project=phone --grep startup-failure` for a focused
run. Playwright starts its own loopback server and saves full-page PNGs in
`test-results/stories/`. The projects cover 1440px desktop, 390px dark phone and
320px narrow phone with both normal and doubled root text. Use
`vp run test:stories --project=enlarged` to check the latter. To inspect a single
development canvas directly, use
`http://127.0.0.1:6006/iframe.html?id=dashboard--printing&viewMode=story`. Find
other IDs in the manager URL after `/story/` or in `/index.json`.

Open the screenshots. Check what appears before scrolling, whether the next
action is easy to find, and whether long text covers or displaces controls.
Exercise the intended action and inspect the result. Capture the same views
again after fixes. A successful render and a page that fits the viewport still
need this visual review.

## Add a scenario

Add a named export to the corresponding `stories/*.stories.ts` file or create a
new one. Use the production component, put synthetic inputs in `stories/fixtures`,
and reset state in the story's `beforeEach`. Share those inputs with component
tests and operator journeys where useful. Keep remote substitutes in
`.storybook/transport.ts`, away from production routes. The headless checks
discover stories from the built index. Add required states to the inventory in
`stories/catalogue.spec.ts` so a rename or deletion cannot silently drop them.
Tests block external requests, WebSockets and service workers. For states reached through an interaction,
use a Storybook `play` function and wait for the visible result in
`stories/catalogue.spec.ts` before capturing evidence.
