<script lang="ts">
	import type { Snippet } from 'svelte';
	import ActionForm from './ActionForm.svelte';
	import {
		emergencyStop,
		reviewSafety,
		submitSafetyAction
	} from '../../routes/safety/safety.remote.js';
	import type { ActionRecord, PrinterSnapshot } from '#lib/domain/printer.js';
	let {
		intent,
		snapshot,
		receipts,
		dismiss,
		onAccepted = () => {}
	}: {
		intent: string;
		snapshot: PrinterSnapshot;
		receipts?: ActionRecord[];
		dismiss?: Snippet;
		onAccepted?: (receipt: ActionRecord) => void;
	} = $props();
	const title = $derived(
		intent === 'restart'
			? 'Restart firmware after safety review?'
			: intent === 'abortProbe'
				? 'Abort the current manual probe?'
				: intent === 'emergency'
					? 'Emergency stop printer?'
					: intent === 'stop'
						? 'Stop the current job?'
						: intent === 'review'
							? 'Review safety outcome'
							: 'Turn off all heaters?'
	);
	const fields = $derived<Record<string, string>>(
		intent === 'restart'
			? { intent, recoveryOf: snapshot.safety?.recovery?.token ?? '' }
			: intent === 'stop'
				? {
						intent,
						recoveryOf:
							snapshot.liveRecovery?.id ??
							snapshot.safety?.actions.find((a) => a.status === 'unknown' && !a.reviewedAt)?.id ??
							'',
						filename: snapshot.job.filename ?? '',
						runId: snapshot.job.runId ?? ''
					}
				: intent === 'cooldown' || intent === 'abortProbe'
					? {
							intent,
							recoveryOf:
								snapshot.liveRecovery?.id ??
								snapshot.safety?.actions.find((a) => a.status === 'unknown' && !a.reviewedAt)?.id ??
								''
						}
					: { intent }
	);
</script>

<h2>{title}</h2>
{#if intent === 'review'}
	<p>
		Inspect the printer. Resolve any hazard. Emergency recovery has its own hazard review and
		firmware restart steps. Review requires a connected, idle printer with all heater targets off.
		This does not clear the original uncertain action.
	</p>
	<ActionForm
		{onAccepted}
		{receipts}
		form={reviewSafety}
		receiptBase="/safety"
		fields={{
			intent: 'review',
			actionId:
				snapshot.safety?.actions.find((a) => a.status === 'unknown' && !a.reviewedAt)?.id ?? ''
		}}
	>
		{#snippet children({ pending, uncertain, name })}<label>
				<input type="checkbox" name={name('confirmed')} value="true" required /> I have inspected
				the printer and resolved the hazard
			</label>
			<div class="dialog-actions">
				{@render dismiss?.()}<button class="button primary" disabled={pending || uncertain}>
					Review safety
				</button>
			</div>{/snippet}
	</ActionForm>
{:else}
	<p>
		{intent === 'restart'
			? 'Records your confirmation that you inspected the printer and resolved the hazard, then restarts Klipper firmware once. Controls remain locked until fresh ready, idle state with heaters off is verified. This does not resume a print.'
			: intent === 'abortProbe'
				? 'Ends the currently observed manual probe helper without accepting or saving its result. The original uncertain action stays locked.'
				: intent === 'emergency'
					? 'Immediately shuts down Klipper. Movement and heating stop; motors may release. Support the gantry if needed. Resolve the hazard before restarting Klipper. This bypasses the normal command queue.'
					: intent === 'stop'
						? `Stops ${snapshot.job.filename ?? 'the displayed job'}. Your printer’s cancel macro runs; it may move the toolhead or turn heaters off. No heater targets will be restored.`
						: 'Sets every heater target to zero. This does not stop a running job or release motors.'}
	</p>
	{#if intent !== 'emergency'}<p>
			The original uncertain action stays locked and will never be replayed.
		</p>{/if}
	<ActionForm
		{onAccepted}
		{receipts}
		form={intent === 'emergency' ? emergencyStop : submitSafetyAction}
		receiptBase="/safety"
		{fields}
	>
		{#snippet children({ pending, uncertain, name })}
			{#if intent === 'restart'}<label>
					<input type="checkbox" name={name('confirmed')} value="true" required /> I have inspected
					the printer, resolved the hazard, and want to restart firmware
				</label>{:else}<input type="hidden" name={name('confirmed')} value="true" />{/if}
			<div class="dialog-actions">
				{@render dismiss?.()}<button
					class={intent === 'emergency' ? 'button danger' : 'button primary'}
					disabled={pending || uncertain}
				>
					{pending
						? 'Submitting…'
						: intent === 'restart'
							? 'Restart firmware'
							: intent === 'abortProbe'
								? 'Abort manual probe'
								: intent === 'emergency'
									? 'Emergency stop'
									: intent === 'stop'
										? 'Stop job'
										: 'Turn off heaters'}
				</button>
			</div>
		{/snippet}
	</ActionForm>
{/if}

<style>
	p {
		line-height: 1.6;
		margin: 1rem 0;
	}
	label {
		display: flex;
		gap: 0.6rem;
		align-items: baseline;
		margin: 1rem 0;
	}
	h2 {
		font-family: 'Newsreader Variable', Georgia, serif;
		font-size: 1.7rem;
	}
</style>
