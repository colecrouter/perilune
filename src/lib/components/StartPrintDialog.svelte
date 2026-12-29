<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { isHttpError } from '@sveltejs/kit';
	import { inspectRun } from '../../routes/jobs/jobs.remote.js';
	import { submitAction } from '../../routes/printer.remote.js';
	import { submitTrackedPrintAction } from '#lib/client/submit-print-action.js';
	import { printActionJournal } from '#lib/client/print-action-journal.svelte.js';
	import { durationLabel, startReason, type JobFile } from '#lib/domain/jobs.js';
	import type { PrinterSnapshot, ActionRecord } from '#lib/domain/printer.js';
	import JobInterventions from './JobInterventions.svelte';
	let {
		snapshot,
		available,
		blocked,
		selectionMissing = false,
		onStarted
	}: {
		snapshot: PrinterSnapshot;
		available: boolean;
		blocked?: string;
		selectionMissing?: boolean;
		onStarted?: (receipt: ActionRecord, id: string) => void;
	} = $props();
	let open = $state(false),
		submitting = $state(false),
		previewFailed = $state(false);
	let file = $state<JobFile>(),
		filename = $state(''),
		failure = $state(''),
		owner = $state('');
	let generation = 0;
	let repeating = $state(false);
	const live = $derived(snapshot.mode === 'moonraker');
	const account = $derived(page.data.user?.id ?? '');
	const journal = $derived(
		printActionJournal.account === account && printActionJournal.entries.length > 0
	);
	const reason = $derived(
		!account || owner !== account || page.data.user?.role === 'viewer'
			? 'Sign in again as an operator.'
			: !available || !snapshot.telemetryReady
				? 'Waiting for the printer connection.'
				: blocked ||
					(!repeating && selectionMissing && 'This file is no longer in the library.') ||
					(printActionJournal.account === account && printActionJournal.error) ||
					(journal
						? 'Resolve the pending print submission before starting another print.'
						: startReason(snapshot))
	);
	export function close() {
		open = false;
		generation++;
	}
	function show(name: string, selected?: JobFile) {
		if (submitting) return;
		generation++;
		owner = account;
		filename = name;
		file = selected;
		repeating = !selected;
		failure = '';
		previewFailed = false;
		open = true;
	}
	export function reviewFile(selected: JobFile) {
		show(selected.name, selected);
	}
	export async function repeat(id: string, name: string) {
		if (submitting) return;
		show(name);
		const token = generation;
		try {
			const result = await inspectRun({ id, filename: name });
			if (token !== generation || !open) return;
			file = result.file;
			failure = result.error ?? '';
		} catch (error) {
			if (token === generation)
				failure = isHttpError(error)
					? error.body.message
					: 'Could not inspect this print. Check the library and try again.';
		}
	}
	async function start() {
		if (!file || reason || submitting || !open) return;
		const fileId = file.id;
		submitting = true;
		failure = '';
		try {
			const receipt = await submitTrackedPrintAction(
				account,
				{ id: crypto.randomUUID(), command: { type: 'start', fileId } },
				submitAction
			);
			close();
			onStarted?.(receipt, fileId);
		} catch (error) {
			failure = isHttpError(error)
				? error.body.message
				: error instanceof Error
					? error.message
					: 'Could not submit the action.';
		} finally {
			submitting = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="dialog-overlay" /><Dialog.Content class="dialog-content">
			<Dialog.Title class="dialog-title">
				{repeating
					? live
						? 'Print again?'
						: 'Simulate again?'
					: live
						? 'Start this print?'
						: 'Start this simulated print?'}
			</Dialog.Title>
			<Dialog.Description class="muted"><strong>{filename}</strong></Dialog.Description>
			{#if file}
				<p>
					{#if live}{repeating
							? 'This restarts the physical print from the beginning.'
							: 'This starts a physical print.'} Check that the bed and toolhead path are clear.
					{:else}{repeating ? 'Simulate from the beginning.' : 'Simulator only.'} Your printer won’t
						move or heat up.{/if}
				</p>
				<div class="summary">
					{#if file.metadata?.thumbnail && !previewFailed}
						<img
							src={file.metadata.thumbnail.startsWith('/api/')
								? resolve('/api/jobs/[operation]', { operation: 'thumbnail' }) + '?id=' + file.id
								: file.metadata.thumbnail}
							alt={`Slicer preview of ${filename}`}
							onerror={() => (previewFailed = true)}
						/>
					{/if}
					<div>
						<p>Material · {file.metadata?.material ?? 'Not reported'}</p>
						<p>Estimate · {durationLabel(file.metadata?.estimatedSeconds ?? null)}</p>
					</div>
				</div>
				<JobInterventions inspection={file.metadata?.manualInterventions} />
				<p class:error-text={Boolean(reason)}>
					{reason ?? (live ? 'Printer ready.' : 'Simulator ready.')}
				</p>
			{:else if !failure}<p role="status">Checking the original file…</p>{/if}
			{#if failure}<p role="alert" class="error-text">{failure}</p>{/if}
			{#if snapshot.liveRecovery || snapshot.safety?.halted || journal}<a href="/recovery">
					Restore print controls →
				</a>{/if}
			<div class="dialog-actions">
				<Dialog.Close class="button secondary" disabled={submitting}>
					{!file ? 'Close' : repeating ? 'Cancel' : 'Keep reviewing'}
				</Dialog.Close>
				{#if file}<button
						class="button primary"
						disabled={Boolean(reason) || submitting}
						onclick={() => void start()}
					>
						{submitting ? 'Submitting…' : live ? 'Start print' : 'Start simulated print'}
					</button>
				{:else if failure}<a class="button primary" href="/jobs" onclick={close}>
						Job library
					</a>{/if}
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<style>
	.summary {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin: 1rem 0;
		overflow-wrap: anywhere;
	}
	.summary img {
		width: 5rem;
		height: 5rem;
		object-fit: contain;
	}
	@media (max-width: 480px) {
		.summary {
			gap: 0.65rem;
			font-size: 0.9rem;
			margin: 0.75rem 0;
		}
		.summary img {
			width: 4rem;
			height: 4rem;
		}
		.dialog-actions {
			margin-top: 1rem;
		}
	}
</style>
