<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { printActionJournal } from '#lib/client/print-action-journal.svelte.js';
	import { isHttpError } from '@sveltejs/kit';
	import type { ActionRequest, ActionRecord, PrinterSnapshot } from '#lib/domain/printer.js';
	import { jobControlReason } from '#lib/domain/current-job.js';
	import { filamentChangeActive } from '#lib/domain/filament-change.js';
	import WorkflowNotice from './WorkflowNotice.svelte';
	import PrintJobActions from './PrintJobActions.svelte';
	import CancelDialog from './CancelDialog.svelte';

	let {
		snapshot,
		available = true,
		role,
		userId,
		submitStop,
		reconcile,
		reviewingStop = false,
		onRecoveryPage = false
	}: {
		snapshot: PrinterSnapshot;
		available?: boolean;
		role?: string;
		userId: string;
		submitStop: (request: ActionRequest & { accountId: string }) => Promise<unknown>;
		reconcile?: (id: string, accountId: string) => Promise<ActionRecord>;
		reviewingStop?: boolean;
		onRecoveryPage?: boolean;
	} = $props();
	const job = $derived(snapshot.job);
	const active = $derived(job.state === 'printing' || job.state === 'paused');
	const operator = $derived(role === 'owner' || role === 'operator');
	const reason = $derived(jobControlReason(snapshot, true, operator));
	const filament = $derived(filamentChangeActive(snapshot.filamentChange));
	const priority = $derived(Boolean(snapshot.safety?.halted || snapshot.liveRecovery));
	const receipt = $derived(
		snapshot.actions
			.filter(
				(a) =>
					['Start print', 'Pause print', 'Resume print', 'Stop print'].includes(a.label) &&
					['queued', 'sending', 'unknown'].includes(a.status) &&
					!a.reviewedAt
			)
			.sort((a, b) => b.createdAt - a.createdAt)[0]
	);
	const printerReady = $derived(
		snapshot.connection === 'connected' && snapshot.telemetryReady && snapshot.klippy === 'ready'
	);
	const fresh = $derived(available && printerReady);
	const paused = $derived(job.state === 'paused');
	// Replace the estimate in its own row during a browser interruption.
	// Keep the space below it for real printer faults and paused-job guidance.
	const updatesLost = $derived(!available && printerReady && active && !paused);
	const staleReason = $derived(
		snapshot.connection === 'connected' && snapshot.klippy !== 'ready'
			? `Klipper is ${snapshot.klippy}. Print controls are unavailable.`
			: !available && printerReady
				? 'Live updates disconnected. Last known progress is retained.'
				: jobControlReason(snapshot, true, true)
	);
	let open = $state(false);
	let reviewed = $state<{ id: string; owner: string; filename: string; runId: string | null }>();
	let mounted = $state(false);
	onMount(() => {
		mounted = true;
		const changed = () => printActionJournal.refresh();
		window.addEventListener('storage', changed);
		return () => window.removeEventListener('storage', changed);
	});
	$effect(() => {
		const account = userId;
		untrack(() => printActionJournal.activate(account));
	});
	$effect(() => {
		const account = userId,
			receipts = snapshot.actions;
		untrack(() => printActionJournal.observe(account, receipts));
	});
	const journalReady = $derived(
		!mounted || (printActionJournal.account === userId && printActionJournal.ready)
	);
	const journalEntry = $derived(
		printActionJournal.account === userId ? printActionJournal.entries[0] : undefined
	);
	const unresolved = $derived(Boolean(journalEntry));
	const uncertainId = $derived(journalEntry?.id ?? '');
	const recoveryReceipt = $derived(
		snapshot.actions.find((a) => a.id === snapshot.liveRecovery?.id)
	);
	const needsRecovery = $derived(
		operator &&
			!snapshot.safety?.halted &&
			!onRecoveryPage &&
			Boolean(
				snapshot.liveRecovery || receipt?.status === 'unknown' || journalEntry?.status === 'unknown'
			)
	);
	const showSubmission = $derived(operator && unresolved && !priority && !onRecoveryPage);

	const sameJob = $derived(
		Boolean(
			reviewed &&
			reviewed.owner === userId &&
			reviewed.filename === job.filename &&
			reviewed.runId === (job.runId ?? null)
		)
	);
	const reviewExpired = $derived(
		Boolean(reviewed && (reviewed.owner !== userId || (fresh && (!sameJob || !active))))
	);
	const maySubmit = $derived(
		fresh && active && !reason && !unresolved && journalReady && receipt?.status !== 'unknown'
	);
	let checking = $state(false),
		checkFailure = $state('');
	async function checkReceipt() {
		const owner = userId,
			id = uncertainId;
		if (!id || !reconcile || checking) return;
		checking = true;
		checkFailure = '';
		try {
			const result = await reconcile(id, owner);
			printActionJournal.observe(owner, [result]);
		} catch {
			if (owner === userId)
				checkFailure =
					'Could not verify this receipt. Nothing was resent; try checking again when connected.';
		} finally {
			checking = false;
		}
	}

	function stop() {
		if (!maySubmit) return;
		reviewed = {
			id: crypto.randomUUID(),
			owner: userId,
			filename: job.filename,
			runId: job.runId ?? null
		};
		open = true;
	}
	async function confirm(coolBed: boolean, coolNozzle: boolean) {
		if (!reviewed || !sameJob || !maySubmit)
			throw Error('The print changed or controls are unavailable. Review its current state.');
		const owner = userId;
		const request: ActionRequest = {
			id: reviewed.id,
			command: {
				type: 'cancel',
				expectedJob: { filename: reviewed.filename, runId: reviewed.runId },
				coolBed,
				coolNozzle
			}
		};
		printActionJournal.begin(owner, request.id, 'Stop print');
		try {
			const receipt = await submitStop({ ...request, accountId: owner });
			if (receipt && typeof receipt === 'object' && 'status' in receipt)
				printActionJournal.observe(owner, [
					receipt as import('#lib/domain/printer.js').ActionRecord
				]);
		} catch (error) {
			if (!isHttpError(error) || error.status >= 500) printActionJournal.unknown(owner, request.id);
			else printActionJournal.reject(owner, request.id);
			throw error;
		}
	}
</script>

{#if needsRecovery}
	<aside class="print-recovery" aria-label="Print recovery">
		<div role="status">
			<strong
				>{(recoveryReceipt ?? receipt ?? journalEntry)?.label === 'Stop print'
					? 'Stop print could not be confirmed'
					: 'Print controls are locked'}</strong
			>
			<p>
				{snapshot.liveRecovery
					? role === 'owner'
						? 'Check the printer and heater targets before unlocking controls.'
						: 'Ask an owner to check the printer and unlock controls.'
					: 'Check the submission outcome before using print controls again.'}
			</p>
		</div>
		<a class="button primary" href="/recovery">Restore print controls →</a>
	</aside>
{/if}
{#if !onRecoveryPage && (active || showSubmission || (operator && printActionJournal.error))}
	<section
		class="print-notice"
		class:stale={!fresh}
		class:paused={paused && fresh}
		aria-label="Print status"
	>
		<WorkflowNotice
			adaptive
			kind={filament && snapshot.filamentChange?.stage === 'review' ? 'attention' : 'progress'}
		>
			{#snippet title()}{active
					? !fresh
						? 'Last known print'
						: paused
							? filament
								? 'Print paused · filament change'
								: 'Print paused'
							: 'Printing'
					: (receipt?.label ??
						(printActionJournal.error
							? 'Print controls unavailable'
							: 'Print action needs review'))}{/snippet}
			{#snippet children()}
				{#if active && job.filename}<p class="filename">{job.filename}</p>{/if}
				{#if active}<div class="progress-row">
						<progress
							aria-label={fresh ? 'Print progress' : 'Last known print progress'}
							max="100"
							value={job.progress === null ? undefined : Math.max(0, Math.min(100, job.progress))}
						></progress><span
							>{job.progress === null
								? 'Progress unavailable'
								: `${Math.round(job.progress)}%`}</span
						>{#if fresh && !paused && !priority && job.remainingMinutes !== null}<span
								>About {job.remainingMinutes} min remaining</span
							>{:else if updatesLost}<span class="muted">Live updates disconnected</span>{/if}
					</div>{/if}
				{#if !fresh}
					{#if !updatesLost}<p class="muted">{staleReason}</p>{/if}
				{:else if filament}<p>
						{snapshot.filamentChange?.stage === 'review'
							? 'Check the printer and review filament-change guidance before continuing.'
							: 'Continue filament-change guidance before resuming.'}
					</p>
				{:else if paused && !priority}
					<p>Check the printer and messages before resuming.</p>
				{/if}
				{#if printerReady && reason && operator && !priority}<p class="muted">{reason}</p>{/if}
				{#if checkFailure && operator}<p role="alert">{checkFailure}</p>{/if}
				{#if printActionJournal.error && operator}<p role="alert">
						{printActionJournal.error}
					</p>{/if}
				{#if showSubmission}
					<p role="status">
						{journalEntry?.status === 'unknown'
							? 'The command will not be resent automatically.'
							: 'Waiting for the printer action to finish.'}
					</p>
					<details>
						<summary>Submission details</summary>
						<a href={`/actions/${uncertainId}`}>View print receipt</a>
					</details>
				{/if}
			{/snippet}
			{#snippet actions()}
				{#if operator && active && !priority && !reviewingStop}<PrintJobActions
						{snapshot}
						available={available && journalReady && !unresolved && receipt?.status !== 'unknown'}
						{operator}
						{userId}
						onStop={stop}
					/>{/if}
				{#if showSubmission && reconcile}<button
						class="button secondary"
						disabled={checking || !available}
						onclick={checkReceipt}>{checking ? 'Checking…' : 'Check submission outcome'}</button
					>{/if}
				{#if !active && !needsRecovery}<a href="/jobs">Job library →</a>{/if}
			{/snippet}
		</WorkflowNotice>
	</section>
{/if}
<CancelDialog
	jobName={reviewed?.owner === userId ? reviewed.filename : undefined}
	{reviewExpired}
	{paused}
	unavailableReason={reviewed?.owner !== userId
		? 'The signed-in account changed. Close this dialog and review the current job.'
		: reviewExpired
			? 'The displayed print changed or ended. Close this dialog and review the current job.'
			: !fresh
				? (staleReason ?? undefined)
				: (reason ??
					(unresolved ? 'Review the stop receipt before another submission.' : undefined))}
	bind:open
	available={maySubmit && sameJob}
	targetsAvailable={fresh && sameJob && active}
	bedTarget={snapshot.heaters.bed.target}
	nozzleTarget={snapshot.heaters.nozzle.target}
	onConfirm={confirm}
/>

<style>
	.print-recovery {
		margin: 0.75rem clamp(1rem, 3vw, 2.5rem);
		padding: 1rem;
		border: 1px solid var(--border);
		border-left: 3px solid var(--danger);
		border-radius: 0.65rem;
		background: var(--surface);
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem 1rem;
	}
	.print-notice {
		padding: 0.75rem clamp(1rem, 3vw, 2.5rem);
	}
	p {
		margin: 0.4rem 0;
		line-height: 1.5;
	}
	.filename {
		overflow-wrap: anywhere;
		font-size: 0.9rem;
	}
	.paused {
		--print-color: var(--warning);
	}
	.stale {
		--print-color: var(--muted);
	}
	.print-notice :global(.workflow-notice:not(.attention)) {
		border-inline-start-color: var(--print-color, var(--accent));
	}
	.paused progress,
	.stale progress {
		--accent: var(--print-color);
	}
	.progress-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem 0.8rem;
		font-size: 0.85rem;
	}
	progress {
		height: 0.5rem;
		flex: 1 1 7rem;
		min-width: 0;
		max-width: 24rem;
	}
	a {
		color: var(--accent);
	}
</style>
