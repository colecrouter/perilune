<script lang="ts">
	import { actionPending } from '#lib/domain/pending-action.js';
	import { liveQuery } from '#lib/client/live-query.js';
	import { onMount } from 'svelte';
	import { liveConnection } from '#lib/client/live-connection.svelte.js';
	import { Dialog } from 'bits-ui';
	import { isHttpError } from '@sveltejs/kit';
	import { resolve } from '$app/paths';
	import ZOffsetAdjustment from '#lib/components/ZOffsetAdjustment.svelte';
	import LiveZCalibration from '#lib/components/LiveZCalibration.svelte';
	import AppShell from '#lib/components/AppShell.svelte';
	import CancelDialog from '#lib/components/CancelDialog.svelte';
	import {
		calibrationActive,
		calibrationReason,
		calibrationSteps,
		type CalibrationCommand
	} from '#lib/domain/calibration.js';
	import { allAxesHomed } from '#lib/domain/motion.js';
	import { heaterTargetsOff } from '#lib/domain/temperature.js';
	import type { PrinterCommand } from '#lib/domain/printer.js';
	import { submitTrackedPrintAction } from '#lib/client/submit-print-action.js';
	import { getPrinter, submitAction } from '../printer.remote.js';
	let { data } = $props();
	const dashboard = liveQuery(getPrinter);
	const initial = $derived(data.initial!.printer);
	const updates = liveConnection(() => dashboard.connected);
	onMount(() => {
		void Promise.resolve(dashboard).catch(() => {});
	});
	const snapshot = $derived(dashboard.current ?? initial);
	const calibration = $derived(snapshot.calibration);
	const session = $derived(calibration.session);
	const active = $derived(calibrationActive(calibration));
	const canOperate = $derived(data.user?.role === 'owner' || data.user?.role === 'operator');
	const owns = $derived(session?.ownerId === data.user?.id);
	const pending = $derived(actionPending(snapshot));
	let submitting = $state(false);
	let failure = $state('');
	let lastAction = $state('');
	let clean = $state(false);
	let clear = $state(false);
	let understand = $state(false);
	let step = $state<(typeof calibrationSteps)[number]>(0.01);
	let observation = $state<'high' | 'even' | 'low' | null>(null);
	let saveOpen = $state(false);
	let cancelOpen = $state(false);
	let stopOpen = $state(false);
	let reviewed = $state<{
		sessionId: string;
		version: number;
		candidate: number;
		force?: boolean;
	}>();
	let stopJob = $state<{ filename: string; runId: string | null }>();
	const sessionId = $derived(session?.id);
	$effect(() => {
		void sessionId;
		observation = null;
	});
	const ready = $derived(snapshot.connection === 'connected' && snapshot.klippy === 'ready');
	const homed = $derived(allAxesHomed(snapshot));
	const heatersOff = $derived(ready && heaterTargetsOff(snapshot));
	const idle = $derived(ready && ['standby', 'complete', 'cancelled'].includes(snapshot.job.state));
	const currentJob = $derived(['printing', 'paused'].includes(snapshot.job.state));
	const startReason = $derived(
		!canOperate ? 'An operator account is required.' : calibrationReason(snapshot)
	);
	const blocked = $derived(
		!canOperate ||
			!owns ||
			!updates.available ||
			snapshot.connection !== 'connected' ||
			snapshot.klippy !== 'ready' ||
			snapshot.storage !== 'healthy' ||
			snapshot.motion.busy !== false ||
			pending ||
			submitting
	);
	const candidate = $derived(session?.candidate ?? calibration.appliedOffset);
	const offsetLabel = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(3)} mm`;
	const receipt = $derived(snapshot.actions.find((action) => action.id === lastAction));
	const samples = [
		{
			id: 'high' as const,
			title: 'Too high',
			description: 'Round strands with gaps. Move closer in small steps.'
		},
		{
			id: 'even' as const,
			title: 'Even and joined',
			description: 'Flat, joined lines without raised ridges. This is the example to aim for.'
		},
		{
			id: 'low' as const,
			title: 'Too low',
			description: 'Rough ridges or scraped material. Raise the nozzle.'
		}
	];
	async function send(command: PrinterCommand) {
		submitting = true;
		failure = '';
		try {
			const result = await submitTrackedPrintAction(
				data.user?.id ?? '',
				{ id: crypto.randomUUID(), command },
				submitAction
			);
			lastAction = result.id;
		} catch (cause) {
			failure =
				isHttpError(cause) && cause.status < 500
					? cause.body.message
					: 'Submission could not be confirmed. Check the current step and offsets before trying again.';
			throw cause;
		} finally {
			submitting = false;
		}
	}
	function sessionCommand(
		command:
			| Omit<Extract<CalibrationCommand, { type: 'calibrationAdjust' }>, 'sessionId' | 'version'>
			| Omit<Extract<CalibrationCommand, { type: 'calibrationStage' }>, 'sessionId' | 'version'>
			| Omit<Extract<CalibrationCommand, { type: 'calibrationFinish' }>, 'sessionId' | 'version'>
	) {
		if (!session) return;
		void send({ ...command, sessionId: session.id, version: session.version }).catch(() => {});
	}
	function review(force = false) {
		if (!session) return;
		reviewed = {
			sessionId: session.id,
			version: session.version,
			candidate: session.candidate,
			force
		};
		failure = '';
	}
	async function save() {
		if (!reviewed) return;
		try {
			await send({
				type: 'calibrationFinish',
				sessionId: reviewed.sessionId,
				version: reviewed.version,
				outcome: 'save'
			});
			saveOpen = false;
		} catch {
			/* failure stays visible in dialog */
		}
	}
	async function cancel() {
		if (!reviewed) return;
		try {
			await send({
				type: 'calibrationCancel',
				sessionId: reviewed.sessionId,
				version: reviewed.version,
				confirmed: true,
				force: reviewed.force
			});
			cancelOpen = false;
		} catch {
			/* failure stays visible in dialog */
		}
	}
</script>

<svelte:head><title>Calibration · Perilune</title></svelte:head>
<AppShell {snapshot} active="Calibration">
	{#if snapshot.mode === 'moonraker'}<div class="calibration-page page-frame serif">
			<h1>Z calibration</h1>
			<LiveZCalibration
				{snapshot}
				userId={data.user?.id ?? ''}
				role={data.user?.role ?? 'viewer'}
				connected={updates.available}
				onSubmit={(command, id) => submitAction({ id, command, accountId: data.user!.id })}
			/>
		</div>{:else}
		<div class="calibration-page page-frame serif">
			<header>
				<h1>Z-offset workshop</h1>
				<p class="scope-note">
					Simulator only. This exercise uses illustrations and adjusts a relative offset. It does
					not probe, print, move the printer, or write printer configuration.
				</p>
			</header>
			{#if failure && !saveOpen && !cancelOpen}<p role="alert" class="error-text">{failure}</p>{/if}
			{#if receipt?.status === 'failed' || receipt?.status === 'unknown'}
				<p role="alert" class="notice">
					{#if receipt.status === 'unknown'}
						The simulator action outcome is unknown. Check the current step and offsets before
						trying again.
						<a href={resolve('/actions/[id]', { id: receipt.id })}>Review action details</a>
					{:else}
						{receipt.message ??
							'The simulator action failed. Review the current step before trying again.'}
					{/if}
				</p>
			{/if}
			{#if !updates.available && !currentJob}
				<p role="status" class="notice">
					Live updates are disconnected. Wait for them to reconnect before continuing.
				</p>
			{/if}
			{#if active && session}
				{#if !owns}
					<p class="session-notice">{session.ownerName} owns this session. You can follow along.</p>
				{/if}
				<ol class="workflow" aria-label="Calibration steps">
					<li
						class:current={session.stage === 'adjusting'}
						aria-current={session.stage === 'adjusting' ? 'step' : undefined}
					>
						1 · Adjust
					</li>
					<li
						class:current={session.stage === 'first-layer'}
						aria-current={session.stage === 'first-layer' ? 'step' : undefined}
					>
						2 · First layer
					</li>
					<li
						class:current={session.stage === 'review'}
						aria-current={session.stage === 'review' ? 'step' : undefined}
					>
						3 · Finish
					</li>
				</ol>
				{#if session.stage === 'adjusting'}
					<ZOffsetAdjustment
						{candidate}
						baseline={session.baseline}
						{blocked}
						bind:step
						onAdjust={(delta) => sessionCommand({ type: 'calibrationAdjust', delta })}
						onContinue={() => {
							observation = null;
							sessionCommand({ type: 'calibrationStage', stage: 'first-layer' });
						}}
					/>
				{:else if session.stage === 'first-layer'}
					<section class="panel">
						<h2>Read the first layer</h2>
						<p class="muted">
							These examples explain the effect of clearance. Choose the example you would aim for
							on a real test print. Perilune has not printed or inspected a layer.
						</p>
						<div class="layer-samples">
							{#each samples as sample}<button
									class="sample"
									class:chosen={observation === sample.id}
									disabled={blocked}
									aria-pressed={observation === sample.id}
									onclick={() => (observation = sample.id)}
								>
									<svg viewBox="0 0 220 130" aria-hidden="true">
										<rect
											width="220"
											height="130"
											rx="12"
											fill="var(--surface)"
										/>{#each Array.from({ length: 6 }) as _, index}<rect
												x="20"
												y={18 + index * (sample.id === 'high' ? 18 : 15)}
												width="180"
												height={sample.id === 'high' ? 10 : 16}
												rx={sample.id === 'high' ? 5 : 2}
												fill={sample.id === 'low' && index % 2 ? 'var(--muted)' : 'var(--accent)'}
											/>{/each}
									</svg><strong>{sample.title}</strong><span>{sample.description}</span>
								</button>{/each}
						</div>
						{#if observation && observation !== 'even'}<p class="notice">
								{observation === 'high'
									? 'Gaps suggest the nozzle is too far away. Return to adjustment and try Z −.'
									: 'Ridges suggest the nozzle is too close. Return to adjustment and try Z +.'}
							</p>{/if}
						<div class="step-actions">
							<button
								class="button secondary"
								disabled={blocked}
								onclick={() => sessionCommand({ type: 'calibrationStage', stage: 'adjusting' })}
							>
								← Back to adjustment
							</button><button
								class="button primary"
								disabled={blocked || observation !== 'even'}
								onclick={() =>
									sessionCommand({ type: 'calibrationStage', stage: 'review', confirmed: true })}
							>
								Review this offset →
							</button>
						</div>
					</section>
				{:else}<section class="panel finish">
						<h2>Keep this adjustment?</h2>
						<div class="candidate-value">{offsetLabel(candidate)}</div>
						<p class="muted">Your starting value was {offsetLabel(session.baseline)}.</p>
						{@render offsetSummary()}
						<div class="finish-options">
							<div>
								<h3>Try it temporarily</h3>
								<p>Apply it in this simulator process. Restarting restores the saved default.</p>
								<button
									class="button secondary"
									disabled={blocked}
									onclick={() => sessionCommand({ type: 'calibrationFinish', outcome: 'apply' })}
								>
									Apply until restart
								</button>
							</div>
							<div>
								<h3>Keep it for next time</h3>
								<p>Save it to Perilune’s database as the simulator default.</p>
								<button
									class="button primary"
									disabled={blocked}
									onclick={() => {
										review();
										saveOpen = true;
									}}
								>
									Save simulator default…
								</button>
							</div>
						</div>
						<button
							class="button secondary"
							disabled={blocked}
							onclick={() => sessionCommand({ type: 'calibrationStage', stage: 'adjusting' })}
						>
							← Adjust again
						</button>
					</section>{/if}
				<section class="session-exit">
					<div>
						{#if owns || data.user?.role === 'owner'}
							<p class="muted">
								Ending the session discards the candidate and releases the printer controls.
							</p>
						{/if}
						<p class="fine-hint">Expires after 10 minutes without a step change or adjustment.</p>
					</div>
					{#if owns}<button
							class="button danger"
							disabled={blocked}
							onclick={() => {
								review();
								cancelOpen = true;
							}}
						>
							Cancel calibration…
						</button>{:else if data.user?.role === 'owner'}<button
							class="button secondary"
							disabled={pending ||
								submitting ||
								!updates.available ||
								snapshot.connection !== 'connected'}
							onclick={() => {
								review(true);
								cancelOpen = true;
							}}
						>
							End abandoned session…
						</button>{/if}
				</section>
			{:else}
				{#if session}<section class="panel outcome" role="status">
						<h2>
							{session.stage === 'saved'
								? 'Saved for your next session.'
								: session.stage === 'applied'
									? 'Applied until restart.'
									: session.stage === 'cancelled'
										? 'Adjustments discarded.'
										: 'Session interrupted.'}
						</h2>
						<p>{session.message}</p>
					</section>{/if}
				{#if snapshot.mode === 'simulator'}{@render offsetSummary()}{/if}
				<section class="panel preparation">
					<h2>Prepare your workspace</h2>
					<p class="muted">
						A real paper test needs a clean nozzle and bed at room temperature. Here, the checklist
						rehearses that preparation while the simulator is idle and homed.
					</p>
					<ul class="prerequisites" aria-label="Automatic printer checks">
						<li>
							<label>
								<input type="checkbox" checked={ready} disabled /> Printer connected and ready
							</label>
						</li>
						<li>
							<label>
								<input type="checkbox" checked={idle} disabled /> No running or paused job
							</label>
						</li>
						<li>
							<label><input type="checkbox" checked={homed} disabled /> All axes homed</label>
						</li>
						<li>
							<label>
								<input type="checkbox" checked={heatersOff} disabled /> Heater targets off for this
								exercise
							</label>
						</li>
					</ul>
					<p class="fine-hint">
						Printer conditions check automatically. Cleanliness and physical clearance still need
						your review.
					</p>
					<div class="preparation-controls">
						{#if currentJob}<button
								class="button secondary"
								disabled={!canOperate ||
									pending ||
									submitting ||
									snapshot.mode !== 'simulator' ||
									!updates.available}
								onclick={() => {
									stopJob = { filename: snapshot.job.filename, runId: snapshot.job.runId ?? null };
									stopOpen = true;
								}}
							>
								Stop current simulation…
							</button>{/if}<button
							class="button secondary"
							disabled={!canOperate ||
								currentJob ||
								homed ||
								pending ||
								submitting ||
								snapshot.mode !== 'simulator' ||
								!updates.available}
							title={homed ? 'All axes are already homed.' : undefined}
							onclick={() => void send({ type: 'home', axes: 'all' }).catch(() => {})}
						>
							Home all axes
						</button><button
							class="button secondary"
							disabled={!canOperate ||
								pending ||
								submitting ||
								snapshot.mode !== 'simulator' ||
								!updates.available ||
								heatersOff}
							title={heatersOff ? 'Both heater targets are already off.' : undefined}
							onclick={() => void send({ type: 'cooldown' }).catch(() => {})}
						>
							Turn heater targets off
						</button>
					</div>
					{#if homed || heatersOff}<p class="fine-hint">
							{homed ? 'All axes are already homed.' : ''}
							{heatersOff ? 'Heater targets are already off; surfaces may still be cooling.' : ''}
						</p>{/if}
					<div class="checklist">
						<label>
							<input type="checkbox" bind:checked={clean} disabled={!canOperate} /> I’ve reviewed
							clean-nozzle and clean-bed preparation.
						</label><label>
							<input type="checkbox" bind:checked={clear} disabled={!canOperate} /> I’ve reviewed
							physical bed clearance.
						</label><label>
							<input type="checkbox" bind:checked={understand} disabled={!canOperate} /> I
							understand this is a simulator exercise, not a probe measurement.
						</label>
					</div>
					{#if startReason}<p class="notice">{startReason}</p>{/if}<button
						class="button primary begin"
						disabled={!updates.available ||
							Boolean(startReason) ||
							!clean ||
							!clear ||
							!understand ||
							submitting}
						onclick={() =>
							void send({
								type: 'calibrationBegin',
								sessionId: crypto.randomUUID(),
								expectedOffset: calibration.appliedOffset,
								confirmed: true
							}).catch(() => {})}
					>
						Begin simulator calibration
					</button>
				</section>
			{/if}
			{#if !active}<aside class="panel resources">
					<h2>Understand the next step</h2>
					<p>
						Probe calibration establishes a reference. First-layer tuning adjusts printing
						clearance. They need different validation before Perilune can safely drive them on your
						printer.
					</p>
					<a
						href="https://www.klipper3d.org/Bed_Level.html#the-paper-test"
						target="_blank"
						rel="noreferrer"
					>
						Klipper: the paper test ↗
					</a><a
						href="https://www.klipper3d.org/Probe_Calibrate.html"
						target="_blank"
						rel="noreferrer"
					>
						Klipper: calibrating a probe ↗
					</a><a href={resolve('/controls')}>Open motion controls →</a>
				</aside>{/if}
		</div>
	{/if}
</AppShell>
<CancelDialog
	available={ready && updates.available}
	targetsAvailable={ready && updates.available}
	unavailableReason="Wait for fresh printer status before stopping the simulation."
	bind:open={stopOpen}
	bedTarget={snapshot.heaters.bed.target}
	nozzleTarget={snapshot.heaters.nozzle.target}
	onConfirm={(coolBed, coolNozzle) =>
		send({ type: 'cancel', coolBed, coolNozzle, expectedJob: stopJob })}
/>
<Dialog.Root bind:open={saveOpen}>
	<Dialog.Portal>
		<Dialog.Overlay class="dialog-overlay" /><Dialog.Content class="dialog-content">
			<Dialog.Title class="dialog-title">Save simulator default?</Dialog.Title><Dialog.Description
				class="muted"
			>
				Save {offsetLabel(reviewed?.candidate ?? candidate)} in Perilune’s database. It will survive
				backend restarts. Your printer configuration will not change.
			</Dialog.Description>{#if failure}<p role="alert" class="error-text">{failure}</p>{/if}
			<div class="dialog-actions">
				<Dialog.Close class="button secondary" disabled={submitting}>
					Keep reviewing
				</Dialog.Close><button
					class="button primary"
					disabled={submitting || pending}
					onclick={() => void save()}
				>
					Save simulator default
				</button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
<Dialog.Root bind:open={cancelOpen}>
	<Dialog.Portal>
		<Dialog.Overlay class="dialog-overlay" /><Dialog.Content class="dialog-content">
			<Dialog.Title class="dialog-title">
				{reviewed?.force ? 'End this operator’s session?' : 'Cancel calibration?'}
			</Dialog.Title><Dialog.Description class="muted">
				Discard the candidate adjustment and restore the previous applied offset. No heater targets
				or saved defaults change.
			</Dialog.Description>{#if failure}<p role="alert" class="error-text">{failure}</p>{/if}
			<div class="dialog-actions">
				<Dialog.Close class="button secondary" disabled={submitting}>
					Keep calibrating
				</Dialog.Close><button
					class="button danger"
					disabled={submitting || pending}
					onclick={() => void cancel()}
				>
					Discard adjustments
				</button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

{#snippet offsetSummary()}
	<dl class="offset-summary">
		<div>
			<dt>Applied in this process</dt>
			<dd><strong>{offsetLabel(calibration.appliedOffset)}</strong></dd>
		</div>
		<div>
			<dt>Saved simulator default</dt>
			<dd><strong>{offsetLabel(calibration.savedOffset)}</strong></dd>
		</div>
	</dl>
{/snippet}

<style>
	.calibration-page {
		--page-content-max: 75rem;
		display: grid;
		gap: 1.2rem;
	}
	.calibration-page > header {
		margin-bottom: 0;
	}
	header p {
		max-width: 44rem;
		margin-top: 0.35rem;
	}
	.scope-note,
	.fine-hint {
		color: var(--muted);
		font-size: 0.82rem;
		line-height: 1.6;
	}
	.notice {
		padding: 0.8rem;
		border: 1px solid var(--border);
		border-radius: 9px;
		background: var(--surface);
		font-size: 0.85rem;
	}
	.offset-summary {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.65rem 1rem;
		padding: 0.75rem 1rem;
		margin: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
	}
	.finish .offset-summary {
		margin-top: 1rem;
	}
	.offset-summary dt,
	.session-notice {
		font-size: 0.85rem;
		color: var(--muted);
	}
	.offset-summary dd {
		margin: 0.2rem 0 0;
		font-variant-numeric: tabular-nums;
	}
	.workflow {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		list-style: none;
		gap: 0.5rem;
		padding: 0;
		margin: 0;
	}
	.workflow li {
		padding: 0.7rem;
		border-bottom: 2px solid var(--border);
		font-size: 0.85rem;
		color: var(--muted);
	}
	.workflow .current {
		color: var(--accent);
		border-color: var(--accent);
		background: var(--accent-soft);
		border-radius: 7px 7px 0 0;
	}
	h2 {
		font-size: 1.8rem;
		margin: 0.5rem 0 0.8rem;
	}
	h3 {
		font-size: 1.3rem;
		margin: 0 0 0.6rem;
	}
	.step-actions {
		grid-column: 1 / -1;
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.8rem;
		margin-top: 1rem;
	}
	.layer-samples {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 1rem;
		margin: 1.5rem 0;
	}
	.sample {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		padding: 0.8rem;
		border-radius: 12px;
		text-align: left;
		color: var(--text);
		background: transparent;
		cursor: pointer;
	}
	.sample svg {
		width: 100%;
	}
	.sample strong {
		font-size: 1rem;
	}
	.sample span {
		color: var(--muted);
		font-size: 0.82rem;
		line-height: 1.6;
	}
	.sample.chosen {
		border-color: var(--accent);
		box-shadow: 0 0 0 1px var(--accent);
		background: var(--accent-soft);
	}
	.candidate-value {
		font-size: 2.5rem;
		color: var(--accent);
		font-variant-numeric: tabular-nums;
		margin: 1.2rem 0;
	}
	.finish-options {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 1rem;
		margin: 1.5rem 0;
	}
	.finish-options > div {
		padding: 1rem;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--surface);
	}
	.finish-options p {
		color: var(--muted);
		font-size: 0.85rem;
		line-height: 1.6;
	}
	.finish-options button {
		width: 100%;
		margin-top: 0.5rem;
	}
	.session-exit {
		border-top: 1px solid var(--border);
		padding-top: 1.3rem;
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 1rem;
	}
	.session-exit p {
		font-size: 0.85rem;
		max-width: 530px;
	}
	.outcome {
		border-color: var(--accent);
	}
	.outcome p {
		font-size: 0.9rem;
		line-height: 1.6;
	}
	.prerequisites label {
		display: flex;
		gap: 0.7rem;
		align-items: start;
	}
	.prerequisites {
		list-style: none;
		display: grid;
		gap: 0.65rem;
		padding: 0;
		font-size: 0.9rem;
	}
	.preparation-controls {
		display: flex;
		flex-wrap: wrap;
		gap: 0.7rem;
		margin: 1.5rem 0;
	}
	.checklist {
		display: grid;
		gap: 0.9rem;
		margin: 1.5rem 0;
	}
	.checklist label {
		display: flex;
		align-items: start;
		gap: 0.7rem;
		font-size: 0.9rem;
		line-height: 1.6;
	}
	input[type='checkbox'] {
		margin-top: 0.3rem;
		accent-color: var(--accent);
		flex-shrink: 0;
	}
	.begin {
		width: 100%;
	}
	.resources p {
		color: var(--muted);
		font-size: 0.9rem;
		line-height: 1.6;
		max-width: 700px;
	}
	.resources a {
		display: inline-block;
		color: var(--accent);
		margin: 0.5rem 1.5rem 0.5rem 0;
		font-size: 0.85rem;
	}
	@media (max-width: 700px) {
		.calibration-page {
			gap: 0.85rem;
		}
		.layer-samples,
		.finish-options {
			grid-template-columns: 1fr;
		}
		.workflow li {
			font-size: 0.75rem;
			padding: 0.6rem 0.4rem;
		}
		.step-actions button,
		.session-exit button {
			width: 100%;
		}
	}
</style>
