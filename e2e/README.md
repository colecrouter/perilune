# Browser journeys (unreleased)

These headless Playwright Test scenarios drive the built app through setup, sign-in and the actual UI. Each test creates its own temporary SQLite installation on loopback. The default connection is the Perilune simulator. The read-only and configuration fixtures use a local Moonraker stand-in with synthetic files shared with [Storybook](../stories/fixtures/klipper.ts). The child process receives an explicit environment, so a developer’s printer settings cannot enable hardware access.

```sh
vp exec playwright install chromium
vp run build
vp run test:e2e
vp run test:e2e configuration-recovery --grep 320px
vp run check:e2e
```

Rebuild after changing app code. To keep evidence from multiple runs, pass a distinct `--output` directory to each run. By default Playwright replaces `test-results/e2e` on each invocation. Look there for screenshots named by state and width, plus traces, server logs and screenshots on failure. Use `vp run test:e2e --list` to find a single scenario. The protocol checks run separately with `vp run test:integration`.

End each Moonraker journey with `printer.assertTraffic()` for read-only access or pass the exact sequence of expected HTTP mutations. This counts failed attempts and dropped responses. The fixture checks the identification key on each WebSocket connection and accepts only the read-only RPCs it implements. Unexpected app exits and failed shutdowns fail the test with the server logs.

## Reviewing recovery

Start with the first viewport at each width. Can you tell why Klipper stopped, what action would recover it, and whether restarting is safe? Verify that the recovery link on Overview is discoverable, long diagnostics remain readable when expanded, and the restored file matches the editor. Review the uncertain case separately. Checking a lost response must leave the printer untouched.

## Overview

Switching accounts in another tab must reject both heater targets, both
individual cooldowns and the combined cooldown. The account-switch journey
checks that each form keeps its draft and creates no action. A reload
confirms that the simulator still has its original targets.

The [Overview journeys](overview.spec.ts) pause an active simulator print, disconnect the printer, reconnect and resume. Review screenshots for duplicate progress, unnecessary command receipts, stale readings and overlapping controls at 1440 and 320 pixels. The 320-pixel keyboard journey opens the stop dialog, opts out of cooling, verifies the heater warning and dismisses the dialog without stopping the print. The [existing platform smoke](../scripts/smoke.mjs) still covers multi-tab delivery, preferences, command uncertainty and other integration boundaries.

## Access and private activity

The [access journeys](access.spec.ts) create a failed receipt, then sign in as a
viewer. Overview must show the print without the failure or its receipt. Each
restricted page must explain the required role. With live updates blocked,
Activity and Recovery must still show the owner's notice. A JavaScript-disabled
browser reviews a stop, sees the rejection after an account change and follows
an accepted pause to its receipt. Inspect the desktop and 320px Overview captures.

## Extrusion

Run this slow journey with `vp run test:e2e:slow`. Run it locally after building the app.

The [extrusion journey](extrusion.spec.ts) stops the simulator print without cooling the nozzle, then navigates away during the 50-second feed. It checks the measured proposal and export, reloads after finishing, and captures the desktop and 320-pixel layouts. On the phone layout it reviews and saves the proposed setting, then exports `printer.cfg` from a fresh configuration page to verify the saved source.

## Movement and restart consent

The [movement journeys](motion.spec.ts) interrupt a jog reply after dispatch,
drop a request before delivery, and check homing after a reload. A separate
browser verifies the JavaScript-disabled form. Inspect the 320px warning and
check that the operator can resolve it without resending a movement.

The [consent journey](configuration-consent.spec.ts) disconnects between polls
and during a longer outage. The saved file must stay unchanged, the export
must match the draft and the restart checkbox must be clear on return. The
[recovery journeys](configuration-recovery.spec.ts) also verify that a manual
repair leaves the original snapshots intact and does not replay a command.

## Job authorization

The [job authorization journeys](job-authorization.spec.ts) hold a metadata read open during file inspection or print review. Signing out in the browser must cancel the independent read, deny the old request and keep the private filename out of the response.

## Configuration coverage

The former configuration smoke script combined these responsibilities. Each row identifies where to extend its coverage.

| Area                | Coverage                                                                                                                                                                                                                                           | Location                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Simulator editor    | Guided and raw edits, reference search, draft isolation, disappearing files, conflicts, backup restoration, protected source and offline refresh                                                                                                   | [Editor journeys](configuration-editor.spec.ts)                        |
| Read-only printer   | Draft export, extrusion calibration handoff, independent edits, reload, dashboard privacy and absence of writes                                                                                                                                    | [Read-only journeys](configuration-readonly.spec.ts)                   |
| Apply and recover   | Startup failure, reload, diagnostic and snapshot exports, Overview entry, explicit restore and verified startup at 320px with a desktop failure capture. Lost acknowledgement, no replay, external edits and operator restrictions run separately. | [Recovery journeys](configuration-recovery.spec.ts)                    |
| Protocol boundaries | Published reference artifact, role checks on SSR and remote calls, cross-origin rejection, server-side read-only enforcement                                                                                                                       | [Configuration protocol checks](../integration/configuration.test.mjs) |

Use role and label locators for actions. Inspect the result before acting again, since Playwright can scroll a hidden action into view automatically. Keep protocol-specific assertions in the boundary checks. New journeys should not depend on generated remote hashes, a wire codec or a production test endpoint.
