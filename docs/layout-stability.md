# Stable workflow layouts (unreleased)

Routine state updates should not move the next control an operator is about to
press. A disabled, unchanged button and its busy accessibility state communicate
submission; routine queued/sending receipts and quiet success do not insert new
paragraphs into basic forms. Failed and uncertain receipts remain actionable.

## Shared conventions

- Size the print summary to the job and the available actions. Show one summary
  per page. Let long errors wrap and keep recovery actions visible. A workshop
  can omit its own progress banner when it already shows the same healthy run.
  Keep interruptions, safety conditions and other workflows visible.
- Local readiness and configuration feedback use a reserved, visually distinct
  scrolling region. Empty regions contain no live announcement. Long messages
  remain readable without changing the controls' positions.
- Loading review content uses a shared skeleton inside a reserved review body.
  Unknown values are placeholders, never fabricated zeroes.
- Keep heater instructions associated with the target field. Numeric readings
  use tabular numerals. Drafts remain editable across telemetry, pending and reconnect states.
- Console and PID readiness appears after their controls; extrusion recovery and
  failures do not insert paragraphs above the measurement controls.

Entering another workflow step, intentionally expanding help, opening a dialog or
adding a genuinely new safety condition can still change the page composition.
Reserve space where a pending update could shift an action under the pointer.
Release it once the workflow ends. Emergency controls remain
outside the scrolling notice details and are never suppressed as routine feedback.

## Layout state gallery

Run `vp run storybook` and open **Components → Layout State Gallery**. Select
Ready, Loading, Pending, Success, Error or Reconnect. The gallery uses synthetic
local controls, sends no printer/configuration requests and is no longer served
as a `/dev/layout-states` application route. Use [Storybook](scenarios.md)
to inspect complete Overview and Configuration screens, including the app shell.

Headless tests switch the same states at 1440, 390 and 320 CSS pixels, measuring
control positions in document coordinates, checking for horizontal overflow and
verifying retained drafts. Real scrolling is not counted as a layout shift.
Review the rendered cases as well as numeric tests: a stable bounding box alone
cannot prove that text is readable or that recovery is understandable.

During browser reconnection (unreleased), pages keep the last server snapshot.
Overview marks the retained readings, hides the time estimate and disables
affected controls. The print summary uses the estimate row to explain the
interruption. An open stop review keeps the operator’s choices and waits for
current heater targets. Browser transport loss alone does not invalidate a saved
mesh. Backend faults and uncertain outcomes remain actionable. Camera playback
retains separate connection feedback.

## Beta core readiness (unreleased)

Secondary text on light tinted surfaces has stronger contrast. Temperature-history
sample labels use ordinary text color with decorative sensor-color markers, so
readings remain legible independently of chart colors. Dark-theme teal text and
the movement destination legend also retain readable contrast.

After a build, `vp run test:smoke:readiness` checks keyboard behavior, Overview
layout and public recovery at desktop and 320px. `vp run test:accessibility` runs
the full sweep in an isolated simulator with synthetic accounts. Its
149 route/state checks cover light/dark core routes at 320, 390, 700 and 1440 CSS
pixels, plus 200% root text enlargement at 640px. It checks document overflow,
automated WCAG 2 A/AA and 2.1 AA rules, page identity and uncaught page errors.
Keyboard checks cover skip-to-main, entering the Overview dialog, forward/backward
focus wrapping, entering/navigating compact menus and Escape focus return. Public
sign-in, password recovery and browser pairing are scanned at 320px and 1440px in both themes.

These are default synthetic states, not a complete accessibility certification.
Existing component and production suites cover retained server state, permission
and failure/unknown flows, draft preservation and dialogs through reconnects. Their
coverage does not imply that every combination of roles, faults and workflows was
included in the automated accessibility sweep. Manual screen-reader, native zoom,
real-device input and owner workflow acceptance remain separate in #107/#35/#52.

## Motion and lunar details (unreleased)

Page content uses a 160ms opacity fade from transparent when its component mounts.
Normal SvelteKit-enhanced anchors retain the document; initial loads and refreshes
remain server-rendered. No cross-document transition API is used; there is no exit delay. Menus enter
with a 100ms opacity fade; the existing 140ms dialog fade is retained. Controls
remain interactive immediately, and system reduced-motion disables these effects.
Incoming telemetry does not remount or reanimate the page frame. Print/recovery
notices outside the content frame, numeric readings and calibration adjustments do
not gain ongoing animation.

The library's unfiltered empty state has a static crescent/orbit mark. An SVG mask
occludes the orbit under the full moon disk, including its dark side. Filtered
no-match states retain the file icon. The prototype's crowded fixed-height dialog
was an illustration issue; application dialogs remain content-sized with bounded
scrolling and padding.

Page width (unreleased): the shared frame is centered and capped at 76rem on
large screens, keeping dashboards, controls, account pages and workshops at a
comfortable width. The configuration editor and job library explicitly use the
100rem wide frame for source editing and file tables. Responsive panel layouts
and mobile gutters remain in place.
