<script lang="ts">
	import { repeatLabel } from '#lib/domain/jobs.js';
	import { page } from '$app/state';
	import type { PrinterSnapshot } from '#lib/domain/printer.js';
	import { jobDescriptions } from '#lib/domain/current-job.js';

	let {
		snapshot,
		onRepeat,
		inLibrary = false
	}: {
		snapshot: PrinterSnapshot;
		onRepeat?: (id: string, name: string) => void;
		inLibrary?: boolean;
	} = $props();
	const job = $derived(snapshot.job);
	const finished = $derived(['complete', 'cancelled', 'error'].includes(job.state));
	const choose = $derived(!inLibrary && (job.state === 'standby' || job.state === 'unknown'));
	const copy = $derived(jobDescriptions[job.state]);
</script>

<!-- Active and paused prints have one shared PrintNotice, including on Jobs. -->
{#if finished || choose}
	<section class="panel job-panel" aria-label={finished ? 'Last print' : 'Printer'}>
		<div>
			<h2>{copy.title}</h2>
			{#if finished && job.filename}<p class="filename">{job.filename}</p>{/if}
			<p class="muted">{copy.description}</p>
		</div>
		<div class="next-actions">
			{#if finished && job.filename}
				{#if onRepeat && page.data.user?.role !== 'viewer'}<form
						method="GET"
						action="/jobs"
						onsubmit={(event) => {
							event.preventDefault();
							onRepeat?.(job.runId ?? '', job.filename!);
						}}
					>
						<input type="hidden" name="q" value={job.filename} /><button
							class="button primary"
							type="submit"
						>
							{repeatLabel(job.state)}
						</button>
					</form>{:else}<a href={`/jobs?q=${encodeURIComponent(job.filename)}`}>
						Find in library
					</a>{/if}
			{:else if !inLibrary}
				<a class="button primary" href="/jobs">Choose a file</a>
			{/if}
			{#if job.state === 'error' && page.data.user?.role !== 'viewer'}
				<a class="button secondary" href="/console">Printer messages</a>
			{/if}
		</div>
	</section>
{/if}

<style>
	.job-panel {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.85rem 1.5rem;
		padding: 1.1rem 1.3rem;
		margin-bottom: 1.2rem;
		overflow-wrap: anywhere;
	}
	.job-panel > div:first-child {
		flex: 1 1 24rem;
		min-width: 0;
	}
	h2 {
		margin: 0;
		font-size: 1.5rem;
	}
	p {
		line-height: 1.5;
		font-size: 0.875rem;
		margin: 0.35rem 0 0;
	}
	.filename {
		font-weight: 600;
	}
	.next-actions {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.next-actions:empty {
		display: none;
	}
	.next-actions .button {
		white-space: normal;
	}
</style>
