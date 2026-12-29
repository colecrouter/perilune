# Overview and everyday printing

Available since **0.1.0-alpha.1**. This guide describes **0.1.0-alpha.2**.

![Overview with synthetic printer data](images/overview.png)

Overview brings together the current job, heater readings, temperature history
and selected camera. The backend owns the printer connection, so another browser
can observe the same job without becoming its controller.

1. Open **Jobs** and upload or select a G-code file. Review its filename and any
   recognized pause/filament-change locations before starting.
2. Follow progress from any page. Pause, resume and stop use the shared print
   notice; stopping asks for confirmation.
3. An accepted request has a receipt. Pending is different from completed, and an
   unknown outcome must be inspected before another action is attempted.
4. If controls are locked, use the explanation and recovery destination in the
   notice. Reloading is not a recovery action.

**Unreleased** — Choose **Print again** or **Review & retry** on the last job
to [review the original file](jobs.md#printing-again-unreleased) without leaving
Overview. Confirm only after clearing the bed.

**Customize** lets you hide and reorder optional panels. Save commits the layout
to your account; Cancel abandons the staged edit. Printer status, safety and heater
readings remain available even when optional panels are hidden. Camera panels stop
viewing when hidden. See [preferences](preferences.md).

Temperature controls retain edits while fresh readings arrive. Reconnection does
not clear the page or input drafts. Physical controls require the host's separate
[opt-ins](live-controls.md); simulator actions do not operate hardware.

For a phone-sized preview, see the [documentation index](README.md#preview).
Related guides: [Jobs and slicers](jobs.md), [camera setup](camera-setup.md),
[action receipts](actions.md), [recovery](recovery.md).

## Following a print (unreleased)

Use the shared print summary to pause, resume or review a stop from any
workspace. The estimate disappears when the job pauses or the connection
drops. **Last known print** labels retained progress until fresh data returns.

The Overview shortcuts show nozzle and bed readings with targets, the current
layer and Z position when reported. Select a reading to reach its controls or
job library. A camera without a configured source occupies a single setup row.
A failed Klipper startup gives owners a direct link to [configuration recovery](configuration.md#recovering-from-a-failed-startup-unreleased).

**Temperature history** puts the chart next to the heater controls when
space allows. Choose the time window above the plot and select a sensor
below it to focus on one trace. Tap a sample or focus the plot and use
the arrow keys. **Return to latest** resumes live inspection. Disconnected
readings are marked **Last known** and the plot keeps its recorded samples.

![Active print, targets, layer, Z and history with synthetic data](images/overview-unreleased.png)
