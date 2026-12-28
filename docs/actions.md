# Basic printer actions

Available since **0.1.0-alpha.1**. This guide describes **0.1.0-alpha.2**.

Basic controls render with the server-observed printer state. Live browser updates
start separately; a page waiting for its first subscription does not report the
printer as disconnected. If live updates cannot connect within ten seconds, or an
established stream drops, affected controls explain their unavailable state.
Charts, camera playback and temperature history are independent of form submission.

Heater targets, cooldown, Home All, pause and resume have ordinary HTML POST forms.
With JavaScript they submit in place with pending state and a receipt link. Without
JavaScript they redirect to an account-bound receipt; refreshing that receipt
never repeats the action. A static page does not update by itself: reload it to
observe later state. Start/stop links lead to a server-rendered review when
JavaScript is not available; hydrated dialogs retain their existing interaction.

A receipt means that the backend accepted the request, not necessarily that the
printer finished executing it. Inspect queued/sending/completed/failed/unknown
status. A submission whose acknowledgement is lost is not automatically resent;
its form remains locked with a link to check the original request ID. A missing
receipt is not proof that a delayed request cannot arrive.

Authorization and readiness are checked by the backend, including at execution.
Forms carry request IDs and job identity rather than silently substituting the
currently active print. Cancel review explicitly chooses whether each heater
cools down. Inputs edited before hydration or during a pending heater request
are preserved.

Live physical execution is available behind `PERILUNE_LIVE_CONTROLS=true`; it is
read-only by default. Motion, heaters and print actions use process-owned
coordination, execution-time checks and unknown-outcome recovery. Enable and
accept those actions only with the printer owner; see [live controls](live-controls.md).

Failure notices (added in **0.1.0-alpha.2**): failed receipts remain in Activity as history.
Successful mesh save, discard, or verified reconciliation resolves earlier failure
alerts belonging to that same mesh workflow. A different workflow's failures
remain visible. Only failures belonging to the signed-in account appear as alerts.

Closing an alert acknowledges its displayed receipts on the server for that
account, across reloads, tabs and devices. The alert remains visible if the
acknowledgement fails. The server omits resolved or acknowledged alerts from the
initial page; there is no browser-storage dismissal after rendering. New failures
still appear. Acknowledgement never clears a workflow lock or changes printer
state.

Console polish (unreleased): following new messages scrolls smoothly after the
initial history position. Reader scrolling or navigation keys stop following;
reduced-motion preferences keep immediate scrolling.

## Forms after upgrading (unreleased)

Reload every open Perilune tab after upgrading. An older tab can still send an
emergency stop. Its other forms cannot submit to the new version. Without
JavaScript, a rejected form opens a page with the reason. Go back to review the original form.

Failure notices now appear with the first Activity or Recovery page, before live
updates connect.

## Checking a move after a connection loss (unreleased)

**Quick movement** keeps each axis’s two jog directions together on a phone.
Completed moves are under **Completed movements**. Failures and uncertain
outcomes stay visible.

If a command may have run, check the printer before moving again. **Check
movement status** checks the original command without sending it again.
In an enhanced browser the tab remembers an unresolved move, motor release
or **Home All** across a reload. Further movements stay disabled until it is
resolved. An undelivered request is closed so a late copy cannot run. For an
uncertain live outcome, follow **Review printer recovery** with an owner.
In the simulator, verify the reported position before acknowledging it.

If another tab switches accounts, reload the page before sending a command.
The stale page rejects movements, including the HTML **Home All** form. A
rejected move leaves no pending receipt. The same check applies to print
controls, heater targets, cooldown and PID calibration. Forms left open during
an upgrade from **0.1.0-alpha.2** also require a reload. Check any unsaved
input before reloading.

## Reviewing an active print (unreleased)

**Print paused** keeps the last progress reading visible and hides the time
estimate. Check the printer and **Printer messages** before resuming. If the
printer connection or browser updates drop, **Last known print** shows the last
reported progress. Wait for live status before using print controls. **Filament
guide** opens instructions while controls are unavailable.

Choose **Stop print** to review the job and heater targets. Both heaters default
to cooling. If you clear either checkbox, the dialog names each heater that will
stay heated. Off or unreported targets default to cooling when you confirm.
**Keep printing** or **Keep paused** closes the review without sending a command.
After you confirm, **Close** dismisses the dialog and the stop request continues.

An open review keeps your choices while reconnecting to the same print. Closing
it, switching accounts or starting a different print resets both choices. If the
stop outcome is unknown, check the printer and heater targets before taking
another action.

## Direct print recovery (unreleased)

When a print submission or printer recovery blocks printing, choose **Restore
print controls** beside the blocked controls. The recovery screen keeps emergency,
uncertain-action, safety-outcome, and browser-submission checks together. Resolving
one item leaves any remaining correction visible. A completed recovery returns you
to Jobs; it never resends Start, Resume, or another uncertain command.

Owners can explicitly stop the current job, abort a manual probe, or turn off
heaters when preparing to review an uncertain safety outcome. Each command remains
bound to the current recovery and requires fresh execution-time checks. Technical
action records remain available as secondary details.
