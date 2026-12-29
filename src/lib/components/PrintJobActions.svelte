<script lang="ts">
	import { filamentChangeActive } from '#lib/domain/filament-change.js';
	import { jobControlReason } from '#lib/domain/current-job.js';
	import type { PrinterSnapshot } from '#lib/domain/printer.js';
	import ActionForm from './ActionForm.svelte';
	import Icon from './Icon.svelte';
	let {
		snapshot,
		available = true,
		operator = true,
		onStop,
		userId
	}: {
		snapshot: PrinterSnapshot;
		available?: boolean;
		operator?: boolean;
		onStop?: () => void;
		userId?: string;
	} = $props();
	const job = $derived(snapshot.job);
	const reason = $derived(jobControlReason(snapshot, available, operator));
	const changingFilament = $derived(filamentChangeActive(snapshot.filamentChange));
	const identity = $derived({ filename: job.filename, runId: job.runId ?? '' });
</script>

{#snippet otherActions()}
	<a
		role="button"
		class="button danger-outline"
		href={`/actions?intent=cancel&filename=${encodeURIComponent(identity.filename)}&runId=${encodeURIComponent(identity.runId)}`}
		aria-disabled={!!reason}
		onkeydown={(event) => {
			if (event.key !== ' ') return;
			event.preventDefault();
			if (!reason && !event.repeat) event.currentTarget.click();
		}}
		onclick={(event) => {
			if (reason || onStop) event.preventDefault();
			if (!reason) onStop?.();
		}}
	>
		<Icon name="stop" size={16} />Stop print
	</a>
	{#if !changingFilament && operator && snapshot.mode === 'moonraker'}<a
			class="button secondary"
			href="/filament"
		>
			{reason ? 'Filament guide →' : 'Change filament…'}
		</a>{/if}
	{#if job.state === 'paused'}<a class="button secondary" href="/console">Printer messages</a>{/if}
{/snippet}

{#if changingFilament}
	<div class="job-actions">
		<a class="button" class:primary={!reason} class:secondary={!!reason} href="/filament">
			{reason ? 'Filament guide →' : 'Continue filament change'}
		</a>
		{@render otherActions()}
	</div>
{:else}
	{#key job.runId}
		<ActionForm
			receipts={snapshot.actions}
			accountId={userId ?? ''}
			fields={{ intent: job.state === 'paused' ? 'resume' : 'pause', ...identity }}
		>
			{#snippet children({ pending, uncertain, outcome })}
				<div class="job-actions">
					<button class="button primary" disabled={!!reason || pending || uncertain}>
						<Icon name={job.state === 'paused' ? 'play' : 'pause'} size={18} />
						{job.state === 'paused' ? 'Resume print' : 'Pause print'}
					</button>
					{@render otherActions()}
				</div>
				{#if job.state === 'paused' && outcome?.status === 'completed' && outcome.label === 'Resume print' && outcome.message}
					<p role="status">{outcome.message}</p>
				{/if}
			{/snippet}
		</ActionForm>
	{/key}
{/if}

<style>
	.job-actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.6rem;
		align-items: stretch;
	}
	.job-actions > * {
		min-width: 0;
	}
	.job-actions .button {
		width: 100%;
		min-height: 2.75rem;
		padding-inline: 0.55rem;
		gap: 0.35rem;
		text-align: center;
		white-space: normal;
		text-wrap: balance;
	}
	.job-actions > :last-child:nth-child(odd) {
		grid-column: 1 / -1;
	}
	@container (max-width: 13rem) {
		.job-actions {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@container (min-width: 22rem) {
		.job-actions:has(> :nth-child(3):last-child) {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.job-actions > :last-child:nth-child(3) {
			grid-column: auto;
		}
	}
</style>
