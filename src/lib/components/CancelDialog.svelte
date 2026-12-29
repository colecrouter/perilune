<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { isHttpError } from '@sveltejs/kit';
	let {
		open = $bindable(false),
		available = true,
		paused = false,
		reviewExpired = false,
		targetsAvailable = true,
		bedTarget,
		nozzleTarget,
		onConfirm,
		jobName,
		unavailableReason
	}: {
		open?: boolean;
		available?: boolean;
		paused?: boolean;
		reviewExpired?: boolean;
		targetsAvailable?: boolean;
		bedTarget: number | null;
		nozzleTarget: number | null;
		onConfirm: (coolBed: boolean, coolNozzle: boolean) => Promise<void>;
		jobName?: string;
		unavailableReason?: string;
	} = $props();
	let coolBed = $state(true);
	let coolNozzle = $state(true);
	const heatWarningId = $props.id();
	let submission = $state<symbol>();
	const submitting = $derived(!!submission);
	let failure = $state('');
	// Choices belong to one open review. A dropped stream only disables it.
	$effect(() => {
		if (!open) submission = undefined;
		if (!open || reviewExpired) {
			coolBed = true;
			coolNozzle = true;
			failure = '';
		}
	});
	const keepBed = $derived(!coolBed && bedTarget !== null && bedTarget > 0);
	const keepNozzle = $derived(!coolNozzle && nozzleTarget !== null && nozzleTarget > 0);
	const showHeatWarning = $derived(targetsAvailable && (keepBed || keepNozzle));
	async function confirm() {
		if (submitting || !available || reviewExpired) return;
		const current = Symbol();
		submission = current;
		failure = '';
		try {
			// An off or unknown target cannot authorize keeping a heater on if
			// it starts heating between the review and execution.
			await onConfirm(!keepBed, !keepNozzle);
			if (submission === current) open = false;
		} catch (cause) {
			if (submission !== current || reviewExpired || !open) return;
			failure = isHttpError(cause)
				? cause.body.message
				: cause instanceof Error
					? cause.message
					: 'Could not stop the print';
		} finally {
			if (submission === current) submission = undefined;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="dialog-overlay" />
		<Dialog.Content class="dialog-content">
			<Dialog.Title class="dialog-title">Stop this print?</Dialog.Title>
			<Dialog.Description class="muted">
				Choose which heaters to cool down after stopping.
			</Dialog.Description>
			{#if jobName}<p class="reviewed-job">{jobName}</p>{/if}
			{#if !available && unavailableReason}<p role="status">{unavailableReason}</p>{/if}
			<div class="cooldown-options">
				<label>
					<input
						type="checkbox"
						aria-label="Cool down nozzle"
						bind:checked={coolNozzle}
						disabled={submitting || !available || !targetsAvailable || !nozzleTarget}
					/><span>
						Cool down nozzle<small>
							{!targetsAvailable
								? 'Waiting for current heater targets.'
								: nozzleTarget === 0
									? 'Target already off; the nozzle may still be cooling.'
									: nozzleTarget === null
										? 'Target unavailable.'
										: `Current target: ${nozzleTarget}°C`}
						</small>
					</span>
				</label>
				<label>
					<input
						type="checkbox"
						aria-label="Cool down bed"
						bind:checked={coolBed}
						disabled={submitting || !available || !targetsAvailable || !bedTarget}
					/><span>
						Cool down bed<small>
							{!targetsAvailable
								? 'Waiting for current heater targets.'
								: bedTarget === 0
									? 'Target already off; the bed may still be cooling.'
									: bedTarget === null
										? 'Target unavailable.'
										: `Current target: ${bedTarget}°C`}
						</small>
					</span>
				</label>
			</div>
			{#if showHeatWarning}
				<div class="heat-warning" role="status" id={heatWarningId}>
					<strong>
						The {keepNozzle ? (keepBed ? 'nozzle and bed' : 'nozzle') : 'bed'} will stay heated
						after stopping.
					</strong>
				</div>
			{/if}
			{#if failure}<p role="alert" class="error-text">{failure}</p>{/if}
			<div class="dialog-actions">
				<Dialog.Close class="button secondary">
					{submitting ? 'Close' : paused ? 'Keep paused' : 'Keep printing'}
				</Dialog.Close><button
					class="button danger"
					aria-describedby={showHeatWarning ? heatWarningId : undefined}
					disabled={submitting || !available || reviewExpired}
					onclick={confirm}
				>
					{submitting ? 'Submitting…' : 'Stop print'}
				</button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<style>
	.heat-warning {
		background: var(--warning-soft);
		border-inline-start: 3px solid var(--warning);
		border-radius: 0.4rem;
		padding: 0.65rem 0.8rem;
		font-size: 0.9rem;
	}
	.reviewed-job {
		overflow-wrap: anywhere;
	}
</style>
