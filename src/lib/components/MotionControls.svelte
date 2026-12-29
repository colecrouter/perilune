<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Dialog } from 'bits-ui';
	import { isHttpError } from '@sveltejs/kit';
	import { actionStatusLabel } from '#lib/client/action-label.js';
	import { submitActionForm } from '../../routes/actions/actions.remote.js';
	import SafetyButton from './SafetyButton.svelte';
	import type { ActionRecord, PrinterSnapshot, PrinterCommand } from '#lib/domain/printer.js';
	import {
		motionReason,
		allAxesHomed,
		jogDestination,
		type Position,
		type Axis
	} from '#lib/domain/motion.js';
	let {
		snapshot,
		canOperate = true,
		transportConnected = true,
		accountId = '',
		onSubmit,
		onCheckReceipt
	}: {
		snapshot: PrinterSnapshot;
		canOperate?: boolean;
		transportConnected?: boolean;
		accountId?: string;
		onSubmit: (command: PrinterCommand, id: string) => Promise<ActionRecord>;
		onCheckReceipt?: (id: string) => Promise<ActionRecord>;
	} = $props();
	type Control = 'quick' | 'destination' | 'home' | 'release';
	type Submission = { id: string; control: Control };
	// The no-script fallback posts this one id through the shared progressive form.
	// Enhanced homing uses the same account-bound submission as every other move.
	const homeId = crypto.randomUUID();
	const formKey = $props.id();
	const nativeHome = submitActionForm.for(formKey);
	const homeField = (field: string) => nativeHome.fields[field].as('text').name;
	const storageKey = untrack(() => (accountId ? `perilune:motion-action:${accountId}` : null));
	let x = $state<number | undefined>(untrack(() => snapshot.motion.position.x ?? undefined));
	let y = $state<number | undefined>(untrack(() => snapshot.motion.position.y ?? undefined));
	let z = $state<number | undefined>(untrack(() => snapshot.motion.position.z ?? undefined));
	let base = $state<Position | null>(null);
	let step = $state(1);
	let pending = $state(false);
	let checking = $state(false);
	let ready = $state(!storageKey);
	let storageError = $state('');
	let feedbackControl = $state<Control>();
	let submission = $state.raw<Submission>();
	let reply = $state.raw<ActionRecord>();
	let error = $state('');
	let unconfirmed = $state(false);
	let dragging = $state(false);
	let clearance = $state(false);
	let releaseOpen = $state(false);
	let keepEngaged = $state<HTMLButtonElement | null>(null);
	const operatorReason = $derived(!canOperate ? 'An operator account is required.' : null);
	const movementPending = $derived(pending || checking || !!submission);
	const blocked = $derived(!ready || movementPending);
	const observed = $derived(snapshot.actions.find((action) => action.id === submission?.id));
	const receipt = $derived(
		observed &&
			(!reply ||
				reply.status === 'queued' ||
				observed.reviewedAt ||
				(!reply.reviewedAt && !['queued', 'sending'].includes(observed.status)))
			? observed
			: reply
	);
	const canCheckReceipt = $derived(
		transportConnected && canOperate && !checking && !!onCheckReceipt
	);
	onMount(() => {
		if (!storageKey) return;
		try {
			const saved = sessionStorage.getItem(storageKey);
			if (saved) {
				const entry: Submission = JSON.parse(saved);
				if (
					!/^[a-f0-9-]{36}$/i.test(entry.id) ||
					!['quick', 'destination', 'home', 'release'].includes(entry.control)
				)
					throw Error('Invalid saved motion submission');
				submission = entry;
				feedbackControl = entry.control;
				unconfirmed = true;
			}
			ready = true;
		} catch {
			storageError = 'Allow site storage and reload to check for unfinished movements.';
		}
	});
	function finish() {
		try {
			// A response from a previous page visit can arrive after a new submission.
			if (storageKey) {
				const saved = sessionStorage.getItem(storageKey);
				if (saved && (JSON.parse(saved) as Submission).id === submission?.id)
					sessionStorage.removeItem(storageKey);
			}
			submission = undefined;
		} catch {
			storageError = 'Allow site storage and reload to finish checking the movement.';
		}
	}
	$effect(() => {
		if (pending || checking || !submission || !receipt) return;
		if (['completed', 'failed'].includes(receipt.status) || receipt.reviewedAt) {
			reply = receipt;
			finish();
		}
	});
	// Keep the full warning and its next action together without scrolling on
	// ordinary progress or pulling focus away from an unrelated input.
	function revealWhenNeeded(node: HTMLElement) {
		if (!needsAttention) return;
		if (
			document.activeElement === document.body ||
			node.parentElement?.contains(document.activeElement)
		)
			node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}
	const needsAttention = $derived(
		!!error ||
			(!pending && (unconfirmed || receipt?.status === 'failed' || receipt?.status === 'unknown'))
	);
	const alreadyHomed = $derived(allAxesHomed(snapshot));
	const homeAllReason = $derived(operatorReason ?? motionReason(snapshot, ['x', 'y', 'z'], true));
	const releaseReason = $derived(operatorReason ?? motionReason(snapshot, [], true));
	const limits = $derived(snapshot.motion.limits);
	const reason = $derived(
		!canOperate
			? 'An operator account is required to move the printer.'
			: motionReason(snapshot, ['x', 'y', 'z'])
	);
	const stale = $derived(
		base !== null &&
			(['x', 'y', 'z'] as const).some((axis) => snapshot.motion.position[axis] !== base![axis])
	);
	const lowering = $derived(z !== undefined && base !== null && z < 5 && z < base.z);
	const mapHeight = $derived(
		limits.x && limits.y
			? (260 * (limits.y.max - limits.y.min)) / (limits.x.max - limits.x.min)
			: 260
	);
	const invalidXY = $derived(
		[
			['X', x, limits.x],
			['Y', y, limits.y]
		]
			.map(([name, value, range]) => {
				const bounds = range as { min: number; max: number } | null;
				return typeof value !== 'number' || !Number.isFinite(value)
					? `Enter a ${name} coordinate.`
					: bounds && (value < bounds.min || value > bounds.max)
						? `${name} must be ${bounds.min}–${bounds.max} mm.`
						: null;
			})
			.find(Boolean) ?? null
	);
	$effect(() => {
		if (!base) {
			x = snapshot.motion.position.x ?? undefined;
			y = snapshot.motion.position.y ?? undefined;
			z = snapshot.motion.position.z ?? undefined;
		}
	});
	function position(): Position | null {
		const p = snapshot.motion.position;
		return p.x !== null && p.y !== null && p.z !== null ? { x: p.x, y: p.y, z: p.z } : null;
	}
	function begin() {
		if (!base) base = position();
		clearance = false;
		if (!submission && feedbackControl === 'destination') error = '';
	}
	function reset() {
		base = null;
		clearance = false;
	}
	function project(axis: 'x' | 'y', value: number) {
		const bounds = limits[axis]!;
		const size = axis === 'x' ? 260 : mapHeight;
		return 20 + (size * (value - bounds.min)) / (bounds.max - bounds.min);
	}
	function select(event: PointerEvent & { currentTarget: EventTarget & SVGSVGElement }) {
		if (!limits.x || !limits.y) return;
		const matrix = event.currentTarget.getScreenCTM();
		if (!matrix) return;
		const point = event.currentTarget.createSVGPoint();
		point.x = event.clientX;
		point.y = event.clientY;
		const local = point.matrixTransform(matrix.inverse());
		begin();
		x =
			Math.round(
				(limits.x.min +
					Math.max(0, Math.min(1, (local.x - 20) / 260)) * (limits.x.max - limits.x.min)) *
					100
			) / 100;
		y =
			Math.round(
				(limits.y.max -
					Math.max(0, Math.min(1, (local.y - 20) / mapHeight)) * (limits.y.max - limits.y.min)) *
					100
			) / 100;
	}
	function key(event: KeyboardEvent) {
		const delta: Record<string, [Axis, number]> = {
			ArrowLeft: ['x', -step],
			ArrowRight: ['x', step],
			ArrowUp: ['y', step],
			ArrowDown: ['y', -step]
		};
		const chosen = delta[event.key];
		if (!chosen) return;
		event.preventDefault();
		begin();
		const bounds = limits[chosen[0]];
		if (!bounds) return;
		if (chosen[0] === 'x')
			x = Math.max(bounds.min, Math.min(bounds.max, (x ?? bounds.min) + chosen[1]));
		else y = Math.max(bounds.min, Math.min(bounds.max, (y ?? bounds.min) + chosen[1]));
	}
	async function submit(command: PrinterCommand, control: Control) {
		if (blocked || !transportConnected || !canOperate) return false;
		const entry = { id: crypto.randomUUID(), control };
		feedbackControl = control;
		reply = undefined;
		unconfirmed = false;
		error = '';
		try {
			if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(entry));
		} catch {
			error = 'Allow site storage before submitting movement. No command was sent.';
			return false;
		}
		submission = entry;
		pending = true;
		try {
			reply = await onSubmit(command, entry.id);
			if (reply.id !== entry.id) {
				reply = undefined;
				unconfirmed = true;
				return false;
			}
			reset();
			return true;
		} catch (cause) {
			if (isHttpError(cause) && [400, 401, 403, 404, 409, 413, 422].includes(cause.status)) {
				error = cause.body.message;
				finish();
			} else {
				unconfirmed = true;
			}
			return false;
		} finally {
			pending = false;
		}
	}
	async function checkReceipt() {
		if (!submission || !onCheckReceipt || !canCheckReceipt || pending) return;
		checking = true;
		error = '';
		try {
			const result = await onCheckReceipt(submission.id);
			if (result.id !== submission.id) throw Error('Receipt ID did not match');
			reply = result;
		} catch {
			error = 'Could not check movement status. Try checking again when connected.';
		} finally {
			checking = false;
		}
	}
	async function direct(target: Partial<Position>) {
		const expected = position();
		if (!expected) return;
		await submit({ type: 'move', target, expectedPosition: expected }, 'quick');
	}
	async function jog(axis: Axis, delta: number) {
		const destination = jogDestination(snapshot.motion, axis, delta);
		if (destination === null) return;
		if (axis === 'z' && destination < 5 && destination < (snapshot.motion.position.z ?? 0)) {
			begin();
			z = destination;
			return;
		}
		await direct({ [axis]: destination });
	}
	const recent = $derived(
		snapshot.actions
			.filter((action) => action.status === 'completed' || action.id !== receipt?.id)
			.filter(
				(action) =>
					action.label.startsWith('Move ') ||
					action.label.startsWith('Home ') ||
					action.label.startsWith('Release ')
			)
			.slice(0, 3)
	);
	const invalidZ = $derived(
		z === undefined || !Number.isFinite(z)
			? 'Enter a Z coordinate.'
			: limits.z && (z < limits.z.min || z > limits.z.max)
				? `Z must be ${limits.z.min}–${limits.z.max} mm.`
				: null
	);
	const active = $derived(
		snapshot.actions.find((action) => action.status === 'queued' || action.status === 'sending')
	);
</script>

{#snippet movementFeedback(control: Control)}
	{#if feedbackControl === control}
		{#key needsAttention}
			<div class="motion-feedback" use:revealWhenNeeded>
				{#if error}<p class="warning" role="alert">{error}</p>{/if}
				{#if submission && !receipt && !pending && unconfirmed}
					<p class="warning" role="alert">
						The command may have run. Check its status before moving again.
					</p>
				{/if}
				{#if receipt && (receipt.status !== 'completed' || unconfirmed) && !pending}
					<p
						class="notice"
						role={['failed', 'unknown'].includes(receipt.status) ? 'alert' : 'status'}
					>
						{#if receipt.status === 'completed'}
							Check the reported position before another move.
						{:else}
							<strong>{actionStatusLabel[receipt.status]}</strong>
							{#if receipt.message}
								· {receipt.message}{/if}
						{/if}
					</p>
				{/if}
				{#if submission && !pending}
					{#if !transportConnected}
						<p class="help">Reconnect or reload to check movement status.</p>
					{/if}
					{#if receipt?.status === 'unknown'}
						{#if snapshot.mode === 'moonraker'}
							<p class="help">An owner must check the printer before restoring controls.</p>
							<a href="/recovery">Review printer recovery</a>
						{:else}
							<p class="help">Check the reported simulator position before moving again.</p>
							<button
								class="button secondary"
								disabled={!transportConnected || !canOperate || snapshot.connection !== 'connected'}
								onclick={() => {
									reply = receipt;
									finish();
								}}
							>
								I checked the simulator position
							</button>
						{/if}
					{/if}
					{#if onCheckReceipt && (receipt?.status !== 'unknown' || snapshot.mode === 'moonraker')}
						<button class="button secondary" disabled={!canCheckReceipt} onclick={checkReceipt}>
							{checking ? 'Checking status…' : 'Check movement status'}
						</button>
					{/if}
				{/if}
			</div>
		{/key}
	{/if}
{/snippet}

<Dialog.Root bind:open={releaseOpen}>
	<section class="motion-panel" aria-labelledby="motion-heading">
		<div class="motion-heading">
			<div>
				<h2 id="motion-heading">Position &amp; movement</h2>
			</div>
			<span class="motion-tag">
				{snapshot.mode === 'simulator'
					? 'Simulator'
					: snapshot.liveControls
						? 'Live controls'
						: 'Live · Read-only'}
			</span>
		</div>

		<div class="position-strip">
			{#each ['x', 'y', 'z'] as axis}<div>
					<span>{axis.toUpperCase()}</span><strong>
						{snapshot.motion.position[axis as Axis]?.toFixed(2) ?? 'Unknown'}
						<small>mm</small>
					</strong><small>
						{snapshot.motion.homed.includes(axis as Axis) ? 'Homed' : 'Not homed'}
					</small>
				</div>{/each}
		</div>
		{#if storageError}<p class="warning" role="alert">{storageError}</p>{/if}
		<div class="motion-primary">
			<div class="motion-tools">
				<div role="group" aria-labelledby="quick-movement-heading">
					<h3 id="quick-movement-heading">Quick movement</h3>
					<fieldset class="step-switch">
						<legend>Step</legend>
						<div class="step-options">
							{#each [0.1, 1, 10] as amount}<label>
									<input type="radio" name="movement-step" value={amount} bind:group={step} /><span>
										{amount} mm
									</span>
								</label>{/each}
						</div>
					</fieldset>
					<p class="help">Jog steps stop at the configured travel boundary.</p>
					{#if reason}<p class="help" role="status">{reason}</p>{/if}

					<div class="jog-buttons axes">
						{#each [['X −', 'x', -1], ['X +', 'x', 1], ['Y −', 'y', -1], ['Y +', 'y', 1], ['Z −', 'z', -1], ['Z +', 'z', 1]] as [name, axis, direction]}<button
								class="button secondary"
								disabled={!transportConnected ||
									!!reason ||
									blocked ||
									jogDestination(snapshot.motion, axis as Axis, Number(direction) * step) ===
										snapshot.motion.position[axis as Axis]}
								title={`${Number(direction) > 0 ? 'Increase' : 'Decrease'} ${String(axis).toUpperCase()}${axis === 'z' ? ' height' : ' position'}`}
								onclick={() => jog(axis as Axis, Number(direction) * step)}
							>
								{name}
							</button>{/each}
					</div>
					{@render movementFeedback('quick')}
				</div>
			</div>
			<div class="setup-controls">
				<div>
					<h3>Home the printer</h3>
					<div class="jog-buttons">
						<form
							method={nativeHome.method}
							action={nativeHome.action}
							class:awaiting-storage={!ready && !storageError}
							onsubmit={(event) => {
								event.preventDefault();
								if (!homeAllReason && !alreadyHomed)
									void submit({ type: 'home', axes: 'all' }, 'home');
							}}
						>
							<input type="hidden" name={homeField('id')} value={homeId} />
							{#if accountId}<input
									type="hidden"
									name={homeField('accountId')}
									value={accountId}
								/>{/if}
							<input type="hidden" name={homeField('intent')} value="home" />
							<input type="hidden" name={homeField('axes')} value="all" />
							<button
								class="button primary home-all"
								disabled={!transportConnected ||
									!!homeAllReason ||
									movementPending ||
									!!storageError ||
									alreadyHomed}
								title={alreadyHomed ? 'All axes are already homed.' : (homeAllReason ?? undefined)}
							>
								Home All
							</button>
						</form>
					</div>
					<p class="help">
						Homing establishes the printer's position.{alreadyHomed
							? ' All axes are already homed.'
							: homeAllReason
								? ` ${homeAllReason}`
								: ''}
					</p>
					{@render movementFeedback('home')}
				</div>
				<div>
					<h3>Disengage motors</h3>
					<div class="jog-buttons">
						<Dialog.Trigger
							class="button secondary"
							disabled={!transportConnected || !!releaseReason || blocked}
							title={releaseReason ?? undefined}
							onclick={() => {
								if (feedbackControl === 'release') error = '';
							}}
						>
							Disengage motors
						</Dialog.Trigger>
					</div>
					<p class="help">
						Home again before moving after disengaging motors.{releaseReason
							? ` ${releaseReason}`
							: ''}
					</p>
					{#if !releaseOpen}{@render movementFeedback('release')}{/if}
				</div>
			</div>
		</div>
		{#if active && active.id !== receipt?.id}<p class="notice" role="status">
				Pending: {active.label} · {actionStatusLabel[active.status]}
			</p>{/if}
		<div class="motion-grid">
			<div class="bed-area">
				<div class="axis-visuals">
					<div class="xy-area">
						{#if limits.x && limits.y}
							<svg
								class="bed-map"
								viewBox={`0 0 300 ${mapHeight + 40}`}
								role="button"
								tabindex="0"
								aria-label="Bed map: preview an XY destination"
								aria-describedby="map-help"
								onkeydown={key}
								onpointerdown={(event) => {
									dragging = true;
									event.currentTarget.setPointerCapture(event.pointerId);
									select(event);
								}}
								onpointermove={(event) => {
									if (dragging) select(event);
								}}
								onpointerup={() => (dragging = false)}
								onpointercancel={() => (dragging = false)}
							>
								<defs>
									<pattern id="bed-grid" width="26" height="26" patternUnits="userSpaceOnUse">
										<path d="M 26 0 L 0 0 0 26" fill="none" stroke="currentColor" opacity=".14" />
									</pattern>
								</defs>
								<rect
									x="20"
									y="20"
									width="260"
									height={mapHeight}
									rx="10"
									class="bed-surface"
								/><rect x="20" y="20" width="260" height={mapHeight} fill="url(#bed-grid)" />
								<text x="20" y={mapHeight + 35}>{limits.x.min}</text><text
									x="280"
									y={mapHeight + 35}
									text-anchor="end"
								>
									X {limits.x.max} mm
								</text><text x="23" y="14">Y {limits.y.max} mm</text>
								{#if snapshot.motion.position.x !== null && snapshot.motion.position.y !== null}<circle
										cx={project('x', snapshot.motion.position.x)}
										cy={20 + mapHeight - (project('y', snapshot.motion.position.y) - 20)}
										r="6"
										class="current-point"
									/>{/if}
								{#if base && x !== undefined && y !== undefined && !invalidXY}<circle
										cx={project('x', x)}
										cy={20 + mapHeight - (project('y', y) - 20)}
										r="11"
										class="destination-point"
									/><path
										d={`M${project('x', x) - 6},${20 + mapHeight - (project('y', y) - 20)}h12 M${project('x', x)},${20 + mapHeight - (project('y', y) - 20) - 6}v12`}
										class="crosshair"
									/>{/if}
							</svg>
							<p id="map-help" class="help">
								Tap or drag to preview. Arrow keys adjust the preview by {step} mm.
								<span class="legend-current">● Reported position</span>
								· <span class="legend-target">◎ Destination</span>
							</p>
						{:else}<div class="map-empty">
								<h3>Waiting for travel limits</h3>
								<p>
									The printer has not reported its reachable area. No bed dimensions are assumed.
								</p>
							</div>{/if}
					</div>
					<div class="z-area">
						{#if limits.z}<label class="z-scale-label">
								Z height preview <span>{limits.z.max} mm</span><input
									class="z-scale"
									type="range"
									min={limits.z.min}
									max={limits.z.max}
									step="0.1"
									bind:value={z}
									oninput={begin}
									aria-label="Z height preview"
								/><span>{limits.z.min} mm</span>
							</label>{:else}<p class="help">Z travel limits unavailable.</p>{/if}
					</div>
				</div>
			</div>
			<div class="destination-form">
				<h3>Destination</h3>
				<div class="coordinate-fields">
					<label>
						X (mm)<input type="number" step="0.01" bind:value={x} oninput={begin} />
					</label><label>
						Y (mm)<input type="number" step="0.01" bind:value={y} oninput={begin} />
					</label><label>
						Z (mm)<input type="number" step="0.1" bind:value={z} oninput={begin} />
					</label>
				</div>
				{#if base && invalidXY}<p class="warning">
						{invalidXY} Enter a valid value; typed destinations are never clamped.
					</p>{/if}
				{#if base && invalidZ}<p class="warning">
						{invalidZ} Typed destinations are never clamped.
					</p>{/if}
				{#if lowering}<label class="clearance">
						<input type="checkbox" bind:checked={clearance} /> I checked bed clearance before
						lowering
					</label>{/if}

				{#if stale}<p class="warning" role="status">
						The printer moved after this preview. Review it using the current position.
					</p>
					<button class="button secondary" onclick={reset}>Use current position</button>{/if}
				{#if reason}<p class="help">{reason}</p>{/if}
				<button
					class="button primary"
					disabled={!transportConnected ||
						!!reason ||
						blocked ||
						!base ||
						stale ||
						!!invalidXY ||
						!!invalidZ ||
						(lowering && !clearance)}
					onclick={() => {
						if (base && x !== undefined && y !== undefined && z !== undefined)
							void submit(
								{
									type: 'move',
									target: { x, y, z },
									expectedPosition: base,
									confirmedLowering: clearance
								},
								'destination'
							);
					}}
				>
					{pending ? 'Submitting…' : 'Move here'}
				</button>
				{@render movementFeedback('destination')}
			</div>
		</div>
		{#if recent.length}
			<section class="recent-movement" aria-label="Recent movement">
				{#each recent.filter((action) => action.status !== 'completed') as action (action.id)}
					<div class="movement-result" role="status">
						<strong>{action.label}</strong><span class="motion-tag">
							{actionStatusLabel[action.status]}
						</span>
						{#if action.message}<p class="warning">{action.message}</p>{/if}
					</div>
				{/each}
				{#if recent.some((action) => action.status === 'completed')}
					<details>
						<summary>Completed movements</summary>
						{#each recent.filter((action) => action.status === 'completed') as action (action.id)}
							<div class="movement-result">
								<strong>{action.label}</strong>
								{#if action.message}<p>{action.message}</p>{/if}
							</div>
						{/each}
					</details>
				{/if}
			</section>
		{/if}
	</section>
	<Dialog.Portal>
		<Dialog.Overlay class="dialog-overlay" /><Dialog.Content
			class="dialog-content motor-dialog"
			onOpenAutoFocus={(event) => {
				event.preventDefault();
				keepEngaged?.focus();
			}}
			onEscapeKeydown={(event) => {
				if (pending) event.preventDefault();
			}}
			onInteractOutside={(event) => {
				if (pending) event.preventDefault();
			}}
		>
			<Dialog.Title class="dialog-title">Disengage all motors?</Dialog.Title>
			<Dialog.Description class="motor-description">
				All motors will stop holding position. Position will become unknown; home the printer again
				before moving.
			</Dialog.Description>
			{#if snapshot.safety?.enabled && canOperate}<SafetyButton {snapshot} />{/if}
			<p class="motor-consequence">Support the gantry: releasing Z can let it fall.</p>
			{#if releaseReason}<p role="status" class="warning">{releaseReason}</p>{/if}
			{@render movementFeedback('release')}
			<div class="motor-actions">
				<Dialog.Close bind:ref={keepEngaged} class="button secondary" disabled={pending}>
					{unconfirmed && feedbackControl === 'release' ? 'Close' : 'Keep motors engaged'}
				</Dialog.Close><button
					class="button danger"
					disabled={!transportConnected || !!releaseReason || blocked}
					onclick={async () => {
						if (!transportConnected || releaseReason || blocked) return;
						if (await submit({ type: 'releaseMotors', axes: 'all', confirmed: true }, 'release'))
							releaseOpen = false;
					}}
				>
					{pending ? 'Disengaging…' : 'Disengage motors'}
				</button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<style>
	.motion-primary {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem;
		border-bottom: 1px solid var(--border);
		padding-bottom: 1rem;
	}
	.motion-feedback {
		scroll-margin-block: 1rem;
	}
	.motion-feedback:empty {
		display: none;
	}
	.motion-primary .setup-controls {
		grid-template-columns: minmax(0, 1fr);
		padding: 0.75rem 0 0;
		border: 0;
	}
	.motion-primary .motion-tools {
		min-width: 0;
	}
	@media (min-width: 1100px) {
		.motion-primary {
			grid-template-columns: minmax(0, 1fr) minmax(16rem, 22rem);
			gap: 2rem;
		}
	}

	.destination-form > .primary {
		width: 100%;
		margin-top: 0.75rem;
	}
	.step-switch {
		width: min(100%, 28rem);
		border: 0;
		padding: 0;
		margin: 0.75rem 0;
		min-width: 0;
	}
	.step-switch legend {
		font-size: 0.85rem;
		margin-bottom: 0.4rem;
	}
	.step-options {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		padding: 4px;
		background: var(--canvas);
		border: 1px solid var(--border-strong);
		border-radius: 10px;
		gap: 4px;
	}
	.step-options label {
		position: relative;
		cursor: pointer;
	}
	.step-options input {
		position: absolute;
		opacity: 0;
		width: 100%;
		height: 100%;
		z-index: 1;
		cursor: pointer;
		min-height: 0;
		padding: 0;
	}
	.step-options span {
		display: grid;
		place-items: center;
		min-height: 44px;
		border-radius: 6px;
		font-variant-numeric: tabular-nums;
	}
	.step-options input:checked + span {
		background: var(--highlight);
		color: var(--highlight-text);
		font-weight: 600;
	}
	.step-options input:focus-visible + span {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.setup-controls {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 1.5rem;
		padding: 1rem 0;
		border-bottom: 1px solid var(--border);
	}
	@media (scripting: enabled) {
		/* Keep the fallback out of reach before we can read a previous submission. */
		.awaiting-storage {
			visibility: hidden;
		}
	}
	.home-all {
		min-width: 140px;
		min-height: 54px;
		font-size: 1rem;
	}

	:global(.motor-dialog) {
		max-height: calc(100dvh - 32px);
		overflow: auto;
	}
	:global(.motor-dialog .motor-description) {
		color: var(--muted);
		line-height: 1.6;
	}
	.motor-consequence {
		margin: 1rem 0;
		padding: 1rem;
		background: var(--canvas);
		border-left: 3px solid var(--border-strong);
		line-height: 1.6;
	}
	.motor-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.75rem;
		margin-top: 1.5rem;
	}
	@media (max-width: 540px) {
		.motor-actions {
			flex-direction: column;
		}
		.motor-actions :global(.button) {
			width: 100%;
		}
	}

	.axis-visuals {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 80px;
		gap: 1rem;
	}
	.z-scale-label {
		justify-items: center;
		font-size: 0.75rem;
	}
	input.z-scale {
		writing-mode: vertical-lr;
		direction: rtl;
		appearance: auto;
		height: 220px;
		width: 44px;
		padding: 0;
		accent-color: var(--accent);
	}
	@media (max-width: 1000px) {
		.motion-grid {
			grid-template-columns: 1fr;
		}
	}
	@media (max-width: 700px) {
		.setup-controls {
			grid-template-columns: 1fr;
			gap: 0.5rem;
		}
		.axis-visuals {
			grid-template-columns: minmax(0, 1fr) 64px;
			gap: 0.6rem;
		}
		input.z-scale {
			height: 150px;
		}
	}

	.recent-movement {
		margin-top: 1.5rem;
		padding-top: 1rem;
		border-top: 1px solid var(--border);
	}
	.recent-movement summary {
		cursor: pointer;
		color: var(--accent);
		padding: 0.65rem 0;
		font-weight: 550;
	}
	.movement-result {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.6rem;
		margin: 0.7rem 0;
	}
	.movement-result > p {
		flex-basis: 100%;
		margin: 0;
	}
	.motion-panel {
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: 18px;
		padding: clamp(1rem, 3vw, 2rem);
	}
	.motion-heading {
		display: flex;
		align-items: start;
		justify-content: space-between;
		gap: 1rem;
	}
	h2 {
		font-size: 2rem;
	}
	h3 {
		font-size: 1.3rem;
		margin-bottom: 0.75rem;
	}

	.motion-tag {
		font-size: 0.75rem;
		background: var(--highlight);
		color: var(--highlight-text);
		padding: 0.4rem 0.7rem;
		border-radius: 20px;
		white-space: nowrap;
	}
	.position-strip {
		display: flex;
		gap: 1rem;
		padding: 1rem 0;
		border-bottom: 1px solid var(--border);
	}
	.position-strip > div {
		flex: 1;
		display: grid;
		gap: 0.25rem;
	}
	.position-strip span {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.position-strip strong {
		font-size: 1.35rem;
		font-variant-numeric: tabular-nums;
	}
	.position-strip small {
		font-size: 0.75rem;
		color: var(--muted);
	}
	.motion-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
		gap: 2rem;
		margin-top: 1.5rem;
	}
	.bed-map {
		width: 100%;
		max-height: 380px;
		touch-action: none;
		cursor: crosshair;
		color: var(--muted);
	}
	.bed-map:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 4px;
		border-radius: 12px;
	}
	.bed-map text {
		fill: var(--muted);
		font-size: 10px;
	}
	.bed-surface {
		fill: var(--canvas);
		stroke: var(--border-strong);
	}
	.current-point {
		fill: var(--accent);
	}
	.destination-point {
		fill: var(--highlight);
		stroke: var(--highlight-text);
		stroke-width: 2;
	}
	.crosshair {
		stroke: var(--highlight-text);
		stroke-width: 1.5;
	}
	.help {
		font-size: 0.8rem;
		color: var(--muted);
		line-height: 1.6;
		margin: 0.65rem 0;
	}
	.legend-current {
		color: var(--accent);
	}
	.legend-target {
		color: var(--text);
	}
	.coordinate-fields {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.75rem;
	}
	label {
		display: grid;
		gap: 0.35rem;
		font-size: 0.85rem;
		font-weight: 500;
	}
	input {
		width: 100%;
		min-height: 44px;
		padding: 0.6rem;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		background: var(--canvas);
		color: var(--text);
		font: inherit;
	}
	.jog-buttons.axes {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	@container (min-width: 28rem) {
		.jog-buttons.axes {
			grid-template-columns: repeat(6, minmax(0, 1fr));
		}
	}
	.jog-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 0.8rem 0;
	}
	.button {
		min-height: 44px;
		white-space: normal;
	}
	.motion-tools {
		container-type: inline-size;
		display: grid;
		grid-template-columns: 1fr;
		gap: 1.5rem;
		margin-top: 0;
		padding-top: 0.75rem;
	}
	.clearance {
		display: flex;
		align-items: start;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	.clearance input {
		width: 20px;
		min-height: 20px;
		margin: 2px 0;
	}
	.warning,
	.notice {
		padding: 0.75rem;
		border-radius: 8px;
		background: var(--warning-soft);
		color: var(--warning);
		font-size: 0.85rem;
		margin: 0.75rem 0;
	}
	.map-empty {
		min-height: 240px;
		display: grid;
		place-content: center;
		text-align: center;
		padding: 1rem;
		background: var(--canvas);
		border-radius: 12px;
	}
	@media (max-width: 700px) {
		.motion-grid,
		.motion-tools {
			grid-template-columns: 1fr;
			gap: 1.25rem;
		}
		.motion-heading {
			flex-wrap: wrap;
			gap: 0.5rem;
		}
		h2 {
			font-size: 1.65rem;
		}
		.position-strip {
			gap: 0.5rem;
		}
		.position-strip strong {
			font-size: 1rem;
		}
	}
</style>
