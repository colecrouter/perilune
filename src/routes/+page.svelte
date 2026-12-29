<script module lang="ts">
	// Vite's CSS preload listeners may retain this factory; keep it outside page state.
	const loadTemperatureHistory = () => import('#lib/components/TemperatureHistory.svelte');
</script>

<script lang="ts">
	import { actionPending } from '#lib/domain/pending-action.js';
	import { liveQuery } from '#lib/client/live-query.js';
	import OverviewCustomizer from '#lib/components/OverviewCustomizer.svelte';
	import { preferencesContext } from '#lib/client/preferences.svelte.js';
	import {
		overviewLayout,
		pairedPanels,
		type OverviewLayout
	} from '#lib/domain/overview-layout.js';
	import { printerLockNotices, canReviewPrinterLock } from '#lib/domain/printer-locks.js';
	import { onMount, tick } from 'svelte';
	import { liveConnection } from '#lib/client/live-connection.svelte.js';
	import ActionForm from '#lib/components/ActionForm.svelte';
	import AppShell from '#lib/components/AppShell.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { isHttpError } from '@sveltejs/kit';
	let TemperatureHistory = $state<
		typeof import('#lib/components/TemperatureHistory.svelte').default | null
	>(null);
	onMount(() => {
		void loadTemperatureHistory()
			.then((module) => (TemperatureHistory = module.default))
			.catch(() => {
				historyUnavailable = true;
			});
	});
	import {
		temperatureSensors,
		heaterTargetsOff,
		temperatureReason
	} from '#lib/domain/temperature.js';
	import HeaterControl from '#lib/components/HeaterControl.svelte';
	import StartPrintDialog from '#lib/components/StartPrintDialog.svelte';
	let review: StartPrintDialog;
	import CurrentJob from '#lib/components/CurrentJob.svelte';
	import CameraPanel from '#lib/components/CameraPanel.svelte';
	import type { PrinterCommand } from '#lib/domain/printer.js';
	import {
		getDashboard,
		getTemperatureHistory,
		submitAction,
		setSimulatorConnection,
		resetSimulator
	} from './printer.remote.js';

	let { data } = $props();
	let revealedTemperature = $state(false);
	const preferences = preferencesContext();
	const layout = $derived(overviewLayout(preferences?.values.overviewLayout));
	async function saveLayout(value: OverviewLayout) {
		if (!preferences) throw Error('Sign in again to save your layout.');
		await preferences.commit({ overviewLayout: value });
		revealedTemperature = false;
	}
	const dashboard = liveQuery(getDashboard);
	const temperatureHistory = getTemperatureHistory();
	const initial = $derived(data.initial!);
	const updates = liveConnection(() => dashboard.connected);
	onMount(() => {
		void Promise.resolve(dashboard).catch(() => {});
		void Promise.resolve(temperatureHistory).catch(() => {
			historyUnavailable = true;
		});
	});
	const snapshot = $derived(dashboard.current?.printer ?? initial.printer);
	const cameraSnapshot = $derived(dashboard.current?.camera ?? initial.camera);
	const samples = $derived(temperatureHistory.current ?? []);
	let historyUnavailable = $state(false);
	onMount(() => {
		let refreshing = false;
		const timer = setInterval(async () => {
			if (refreshing || !dashboard.connected) return;
			refreshing = true;
			try {
				await temperatureHistory.refresh();
				historyUnavailable = false;
			} catch {
				historyUnavailable = true;
			} finally {
				refreshing = false;
			}
		}, 5000);
		return () => clearInterval(timer);
	});

	let submitting = $state(false);
	let errorMessage = $state('');
	const pending = $derived(actionPending(snapshot));
	const live = $derived(snapshot.mode === 'moonraker');
	const readOnly = $derived(
		(live && !snapshot.liveControls) ||
			!!snapshot.liveRecovery ||
			!!snapshot.configurationBusy ||
			snapshot.motion.calibration ||
			data.user?.role === 'viewer'
	);
	let configurationAttention = $state(false);
	const connected = $derived(snapshot.connection === 'connected');
	const transportConnected = $derived(updates.available);
	const sensors = $derived(temperatureSensors(snapshot));
	const active = $derived(snapshot.job.state === 'printing' || snapshot.job.state === 'paused');
	const thermalReady = $derived(
		transportConnected && connected && snapshot.klippy === 'ready' && snapshot.telemetryReady
	);
	const connectionLabel = $derived.by(() => {
		if (!transportConnected) return 'Reconnecting';
		if (!connected) return 'Printer unavailable';
		if (snapshot.safety?.halted) return 'Emergency stop';
		if (snapshot.klippy !== 'ready') return `Klipper ${snapshot.klippy}`;
		if (!snapshot.telemetryReady) return 'Waiting for status';
		if (snapshot.liveRecovery) return 'Controls locked';
		if (snapshot.configurationBusy) return 'Checking configuration';
		return configurationAttention ? 'Check configuration' : 'Connected';
	});
	const controlMode = $derived.by(() => {
		if (data.user?.role === 'viewer') return 'Viewer access';
		if (!snapshot.liveControls) return 'Read-only connection';
		if (!thermalReady || readOnly || snapshot.safety?.halted) return 'Controls unavailable';
		if (configurationAttention) return 'Review configuration before using controls';
		return 'Controls shared across operators';
	});
	const paired = $derived(pairedPanels(layout, cameraSnapshot.configured, revealedTemperature));
	const alreadyOff = $derived(thermalReady && heaterTargetsOff(snapshot));
	const controlLock = $derived(
		thermalReady &&
			!snapshot.safety?.halted &&
			!snapshot.liveRecovery &&
			(snapshot.mode === 'simulator' || snapshot.liveControls) &&
			data.user?.role !== 'viewer'
			? printerLockNotices(snapshot)[0]
			: undefined
	);
	const thermalReason = $derived(
		data.user?.role === 'viewer'
			? 'An operator account is required to change temperatures.'
			: readOnly && controlLock
				? controlLock.message
				: temperatureReason(snapshot)
	);
	const busy = $derived(submitting || pending || snapshot.storage === 'degraded');
	async function send(command: PrinterCommand) {
		if (command.type === 'pause' || command.type === 'resume' || command.type === 'cancel')
			command = {
				...command,
				expectedJob: command.expectedJob ?? {
					filename: snapshot.job.filename,
					runId: snapshot.job.runId ?? null
				}
			};
		submitting = true;
		errorMessage = '';
		try {
			await submitAction({ id: crypto.randomUUID(), command, accountId: data.user!.id });
		} catch (cause) {
			errorMessage = isHttpError(cause)
				? cause.body.message
				: cause instanceof Error
					? cause.message
					: 'Could not submit action';
			throw cause;
		} finally {
			submitting = false;
		}
	}
	async function control(task: () => Promise<unknown>) {
		errorMessage = '';
		try {
			await task();
		} catch (cause) {
			errorMessage = cause instanceof Error ? cause.message : 'Could not update simulator';
		}
	}
</script>

<svelte:head>
	<title>Overview · Perilune</title><meta
		name="description"
		content="Perilune printer control development preview"
	/>
</svelte:head>
<AppShell
	{snapshot}
	onRecovery={(recovery) => {
		const record = recovery?.application;
		configurationAttention =
			(record?.phase === 'error' && record.outcomeReason !== 'not-dispatched') ||
			record?.phase === 'unknown';
	}}
>
	<div class="dashboard page-frame serif">
		<header class="page-header">
			<div>
				<h1>Overview</h1>
				{#if live || readOnly}<p
						class="mode"
						aria-label={live ? 'Live printer mode' : 'Viewer mode'}
					>
						{live ? 'Live printer' : 'Simulator'} · {controlMode}
					</p>{/if}
			</div>
			<div class="header-tools">
				<OverviewCustomizer value={layout} onSave={saveLayout} />
				<span class="connection-status">
					<span class="status-dot" class:offline={connectionLabel !== 'Connected'}
					></span>{connectionLabel}
				</span>
			</div>
		</header>
		{#if !live && !readOnly}<section class="simulator-banner" aria-label="Simulator controls">
				<div>
					<Icon name="monitor" size={24} />
					<p><strong>Simulator</strong><span> · No physical printer is controlled</span></p>
				</div>
				<div class="banner-actions">
					<button
						class="button secondary"
						onclick={() => control(() => setSimulatorConnection(!connected))}
					>
						{connected ? 'Disconnect' : 'Reconnect'}
					</button><button
						class="button subtle"
						disabled={busy || data.user?.role === 'viewer'}
						onclick={() => control(() => resetSimulator())}
					>
						Reset demo
					</button>
				</div>
			</section>{/if}
		{#if !active && !thermalReady && !configurationAttention}<div
				class="reconnect-banner"
				role="status"
			>
				<strong>{connectionLabel}</strong><span>
					Last known values remain visible. Your inputs are preserved.
				</span>
			</div>{/if}
		{#if snapshot.storage === 'degraded'}<div class="reconnect-banner" role="status">
				<strong>Action history storage is recovering</strong><span>
					Commands are paused. Uncertain actions will not be replayed.
				</span>
			</div>{/if}
		{#if errorMessage}<p class="error-text" role="alert">{errorMessage}</p>{/if}
		<div
			class="thermal-glance"
			class:stale={!thermalReady}
			role="region"
			aria-label="Printer summary"
		>
			{#each sensors.filter((sensor) => sensor.heater) as sensor}
				<a
					href="#temperature-controls"
					onclick={async (event) => {
						event.preventDefault();
						revealedTemperature = true;
						await tick();
						document.getElementById('temperature-controls')?.focus();
					}}
				>
					<span>{sensor.label}</span><strong>
						{sensor.current === null ? 'Unknown' : `${Math.round(sensor.current)}°C`}
					</strong><small>
						{#if !thermalReady}<span>Last known</span>{/if}Target: {sensor.target === null
							? 'unknown'
							: `${sensor.target}°C`}
					</small>
				</a>
			{/each}
			{#if active && snapshot.job.layer !== null}
				<a href="/jobs" class="job-layer">
					<span>Layer</span><strong>
						{snapshot.job.layer}{snapshot.job.totalLayers !== null
							? ` / ${snapshot.job.totalLayers}`
							: ''}
					</strong><small>
						{#if !thermalReady}<span>Last known</span>{/if}Job library&nbsp;→
					</small>
				</a>
			{/if}
			{#if snapshot.motion.position.z !== null && snapshot.motion.homed.includes('z')}
				<a href="/controls">
					<span>Z position</span><strong>{snapshot.motion.position.z.toFixed(2)} mm</strong><small>
						{#if !thermalReady}<span>Last known</span>{/if}Controls&nbsp;→
					</small>
				</a>
			{/if}
		</div>
		{#if !active && ((thermalReady && !configurationAttention) || ['complete', 'cancelled', 'error'].includes(snapshot.job.state))}
			<div class="job-anchor">
				<StartPrintDialog bind:this={review} {snapshot} available={transportConnected} /><CurrentJob
					{snapshot}
					onRepeat={(id, name) => void review.repeat(id, name)}
				/>
			</div>{/if}
		<div class="overview-panels" class:compact={layout.preset === 'compact'}>
			{#each layout.order as panel (panel)}
				<div
					class="overview-module"
					class:wide={!paired.has(panel)}
					hidden={layout.hidden.includes(panel) &&
						!(panel === 'temperature' && revealedTemperature)}
					data-overview-panel={panel}
				>
					{#if panel === 'camera'}{#if !layout.hidden.includes(panel)}<CameraPanel
								camera={cameraSnapshot}
							/>{/if}
					{:else if panel === 'temperature'}
						<section class="panel temperature-panel" id="temperature-controls" tabindex="-1">
							<div class="section-header">
								<h2>Temperature</h2>
								<ActionForm
									accountId={data.user!.id}
									receipts={snapshot.actions}
									fields={{ intent: 'cooldown' }}
								>
									{#snippet children({ pending, uncertain })}<button
											class="button secondary"
											disabled={!thermalReady ||
												busy ||
												readOnly ||
												!!thermalReason ||
												alreadyOff ||
												pending ||
												uncertain}
										>
											Cool down nozzle &amp; bed
										</button>{/snippet}
								</ActionForm>
							</div>
							{#if thermalReason}<p class="muted">
									{thermalReason}
									{#if readOnly && controlLock && canReviewPrinterLock(controlLock, data.user?.role)}<a
											href={controlLock.href}
										>
											{controlLock.label} →
										</a>{/if}
								</p>{/if}
							{#if alreadyOff}<p class="muted">
									Both heater targets are already off. The heaters may still be cooling.
								</p>{/if}
							<div class="heater-list">
								{#if sensors.some((sensor) => sensor.id === 'extruder')}<HeaterControl
										receipts={snapshot.actions}
										heater="nozzle"
										accountId={data.user!.id}
										progressive
										current={snapshot.heaters.nozzle.current}
										target={snapshot.heaters.nozzle.target}
										{readOnly}
										available={thermalReady &&
											snapshot.heaters.nozzle.current !== null &&
											snapshot.heaters.nozzle.target !== null}
										pending={busy || !transportConnected || !!thermalReason}
										onSet={(target) => send({ type: 'temperature', heater: 'nozzle', target })}
									/>{/if}{#if sensors.some((sensor) => sensor.id === 'heater_bed')}<HeaterControl
										receipts={snapshot.actions}
										heater="bed"
										accountId={data.user!.id}
										progressive
										current={snapshot.heaters.bed.current}
										target={snapshot.heaters.bed.target}
										{readOnly}
										available={thermalReady &&
											snapshot.heaters.bed.current !== null &&
											snapshot.heaters.bed.target !== null}
										pending={busy || !transportConnected || !!thermalReason}
										onSet={(target) => send({ type: 'temperature', heater: 'bed', target })}
									/>{/if}
							</div>
							{#if snapshot.additionalTemperatures.length}<div class="additional-sensors">
									<h3>Additional sensors</h3>
									<dl class="connection-list">
										{#each snapshot.additionalTemperatures as sensor}<div>
												<dt>{sensor.label}</dt>
												<dd>
													{thermalReady && sensor.current !== null
														? `${sensor.current.toFixed(1)}°C`
														: 'Unavailable'}{#if sensor.heater}
														· target {thermalReady && sensor.target !== null
															? `${sensor.target}°C`
															: 'unavailable'}{/if}
												</dd>
											</div>{/each}
									</dl>
									<p class="muted small">Additional heaters are monitored read-only.</p>
								</div>{/if}
						</section>
					{:else if panel === 'history'}<section class="panel history-panel">
							{#if TemperatureHistory}<TemperatureHistory
									standalone
									combined
									{samples}
									{sensors}
									connected={thermalReady}
									unavailable={historyUnavailable}
								/>{:else}<p class="muted">
									Temperature history loads separately from controls.
								</p>{/if}
						</section>
					{:else}
						<details class="panel connection-details">
							<summary>Connection details <span class="muted">{connectionLabel}</span></summary>
							<dl class="connection-list">
								<div>
									<dt>Moonraker</dt>
									<dd>
										<span class="status-dot" class:offline={!connected || !transportConnected}
										></span>{!transportConnected
											? 'Reconnecting'
											: connected
												? 'Connected'
												: 'Disconnected'}
									</dd>
								</div>
								<div>
									<dt>Klipper</dt>
									<dd>
										<span
											class="status-dot"
											class:offline={!transportConnected ||
												!connected ||
												snapshot.klippy !== 'ready'}
										></span>{!connected || !transportConnected
											? 'Unavailable'
											: snapshot.klippy.charAt(0).toUpperCase() + snapshot.klippy.slice(1)}
									</dd>
								</div>
							</dl>
							<small class="snapshot-meta">
								{!thermalReady ? 'Last known state' : live ? 'Live state' : 'Simulated state'} ·
								revision
								{snapshot.revision}{#if live}<br />{snapshot.telemetryAt === null
										? 'Awaiting telemetry'
										: `Last telemetry ${new Date(snapshot.telemetryAt).toLocaleTimeString()}`} · {snapshot
										.availableObjects.length} available objects{/if}
							</small>
						</details>{/if}
				</div>
			{/each}
		</div>
		<footer class="page-footer">Development preview <a href="/roadmap">What’s next</a></footer>
	</div>
</AppShell>

<style>
	.job-anchor {
		margin-bottom: 1rem;
	}
	.overview-panels {
		display: grid;
		grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
		gap: 1rem;
		align-items: start;
	}
	.overview-module {
		min-width: 0;
	}
	.overview-module[hidden] {
		display: none;
	}
	.overview-module.wide {
		grid-column: 1 / -1;
	}
	.overview-panels.compact {
		grid-template-columns: minmax(0, 1fr);
	}

	.temperature-panel {
		container-type: inline-size;
	}
	@container (min-width: 48rem) {
		.heater-list {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(21rem, 1fr));
			gap: 2rem;
		}
		.heater-list :global(.heater + .heater) {
			border-top: none;
			border-inline-start: 1px solid var(--border);
			padding-inline-start: 2rem;
		}
	}
	.additional-sensors {
		margin-top: 1rem;
		border-top: 1px solid var(--border);
		padding-top: 1rem;
	}
	.additional-sensors h3 {
		font-size: 1rem;
	}
	.dashboard {
		padding-block-start: clamp(0.85rem, 1.6vw, 1.5rem);
	}
	.dashboard > .page-header {
		flex-direction: row;
		flex-wrap: wrap;
		align-items: center;
		margin-bottom: 1rem;
		gap: 0.75rem;
	}
	.page-header > div {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.mode {
		color: var(--muted);
		font-size: 0.85rem;
		line-height: 1.5;
		margin: 0;
	}
	.thermal-glance {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
		gap: 0.75rem;
		margin-bottom: 1rem;
	}
	.thermal-glance a {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 0.5rem;
		row-gap: 0.2rem;
		min-width: 0;
		overflow-wrap: anywhere;
		padding: 0.75rem 0.9rem;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--surface);
		color: var(--text);
		text-decoration: none;
		font-size: 0.9rem;
	}
	.thermal-glance.stale small {
		display: flex;
		flex-wrap: wrap;
		gap: 0.15rem 0.55rem;
	}
	.thermal-glance.stale small span {
		white-space: nowrap;
	}
	.thermal-glance a:hover {
		border-color: var(--accent);
	}
	.thermal-glance strong {
		font-variant-numeric: tabular-nums;
		font-size: 1.05rem;
	}
	.thermal-glance small {
		flex-basis: 100%;
		color: var(--muted);
	}
	@media (max-width: 900px) {
		.overview-panels {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 1120px) {
		.thermal-glance strong {
			flex-basis: 100%;
		}
	}
	@media (max-width: 680px) {
		.dashboard > .page-header {
			align-items: flex-start;
		}
		.thermal-glance {
			grid-template-columns: repeat(auto-fit, minmax(min(100%, max(6.5rem, 40%)), 1fr));
			gap: 0.5rem;
		}
		.thermal-glance a {
			padding: 0.65rem;
		}
		.thermal-glance a:last-child:nth-child(odd) {
			grid-column: 1 / -1;
		}
		.connection-status {
			white-space: normal;
		}
	}

	.connection-details {
		padding: 1rem 1.3rem;
	}
	.connection-details summary {
		cursor: pointer;
		font-size: 0.85rem;
		font-weight: 550;
	}
	.connection-details summary span {
		display: block;
		font-size: 0.75rem;
		font-weight: normal;
		margin-top: 0.35rem;
	}
</style>
