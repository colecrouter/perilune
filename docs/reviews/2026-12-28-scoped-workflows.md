# Operator workflows and request authority (unreleased)

The review started with a running print, an interrupted move and a rejected
Klipper file. The browser journeys use temporary installations and synthetic
printer data. The [scenario catalogue](../scenarios.md) reproduces Overview
and configuration recovery states without a running app.

## What changed after inspection

- On a 1440 × 900 screen, the [Overview](../overview.md#following-a-print-unreleased)
  now shows the print, targets, layer, Z position and the whole temperature
  plot before scrolling. A disconnected print keeps its last reading and
  drops its estimate. A rejected pause stays in view even on a narrow screen.
- A [startup failure](../configuration.md#recovering-from-a-failed-startup-unreleased)
  leads with the relevant Klipper message, the file and a confirmed restore.
  Long reports and snapshot exports remain available. The editor distinguishes
  a firmware rejection from a local syntax check.
- A lost movement reply keeps the next action beside the movement controls.
  Reloading the tab preserves the original request ID. Reconciliation closes
  an undelivered ID against late arrival. No movement is replayed.
- A repeated print summary, tall empty camera panel, clipped editor controls
  and misplaced calibration feedback were visible in the initial captures.
  The review covered the first screen, the rest of the page, keyboard use,
  dark mode and doubled root text at 320px.

## Independent review

Reviewers checked authorization, process lifetime, recovery, the test harness
and the visible workflows. The resulting changes and regression cases cover
the following failures.

- Session loss during file reads, queue admission and database writes.
  The [named executors](../frontend-remote-functions.md) retain process-owned
  services and check fresh authority. File removal and print start share
  admission. A stale tab cannot send an action under another account.
- Acknowledgement loss, externally changed files and expired review data.
  A manual repair requires a fresh owner decision for the saved revision and
  a ready, idle printer. It leaves the previous restart unverified.
- Upgrade from alpha.2 with a matched snapshot, stale write verification,
  an empty startup diagnostic, a request that expired before dispatch or a
  refused restore. Unresolved changes keep their hold across restarts.
- Hidden rejection messages, stale heater choices, restart consent surviving
  brief disconnects and movement requests that lost their response.
- Unexpected WebSocket calls, dropped write responses, fixture shutdown and
  Kit imports that opened a local installation during component tests.

The last independent review found no remaining blocker in the isolation and
upgrade fixes. Browser tests ran with a disposable database path under both
the default environment and `NODE_ENV=production`. Neither run created a
database. The upgrade tests also cover both snapshot matches with and without
a retained diagnostic.

### Follow-up review of progressive forms

An independent review of `37c1601` covered the
[progressive forms, viewer projection and HTTP 403 pages](../frontend-remote-functions.md).
It found one high-severity issue. An emergency stop confirmed in a page left open
from alpha.2 posted to a removed action and never reached the printer.

`/safety` now accepts that one legacy intent from a current operator. It uses the
same validation and safety operation as the new form. A repeated ID returns its
receipt without another stop. Other legacy intents submit nothing.

The [upgrade rehearsal](../releases.md#local-verification) kept pages open from
the built `v0.1.0-alpha.2` and `3f54595` versions while this candidate replaced
them. Overview, the enhanced confirmation and the JavaScript-disabled
confirmation each sent one stop to a synthetic printer. The account had become
an operator during the upgrade. The same rehearsal failed against `37c1601`.
The production smokes retain both request formats, replay and denied roles.

An old enhanced tab cannot follow the new live updates. It may keep showing
**Stopping…** until it is reloaded.

## Reproduction and limits

The final working tree passed 908 Vitest tests, 76 Storybook checks, 15
production smoke suites and 36 browser journeys. The readiness suite covered
143 accessibility and reflow scans. The complete `pnpm validate` run included the
install bundle's Compose test.

Before progressive forms and viewer privacy were added, a Linux amd64 candidate
passed fresh installation, enrollment, backup, upgrade from `v0.1.0-alpha.2`
and rollback with the matching backup. Compose, the container smoke and synthetic
camera checks also passed. Repeat these for the final commit. Hosted CI and
native ARM64 remain unverified.

Run [the browser checks](../browser-testing.md), inspect the saved images and
run `pnpm validate`. The [distribution rehearsal](../releases.md) uses a
previous image, a fresh candidate and disposable volumes. CI retains scenario
and journey images separately. Keep captures and traces from real installations
private.

The [beta ledger](../beta-readiness.md) tracks physical printer acceptance,
device coverage and the release decision. The synthetic checks do not cover
printer-specific mechanics, drivers or external clients writing concurrently.
