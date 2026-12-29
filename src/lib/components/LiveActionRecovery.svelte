<script lang="ts">
	import { safetyReason } from '#lib/domain/safety.js';
	import type { PrinterSnapshot } from '#lib/domain/printer.js';
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { Dialog } from 'bits-ui';
	import { recoverLiveAction } from '../../routes/printer.remote.js';
	let {
		snapshot,
		inline = false,
		corrections
	}: { snapshot?: PrinterSnapshot; inline?: boolean; corrections?: Snippet } = $props();
	const recovery = $derived(snapshot?.liveRecovery);
	let pausedConfirmed = $state(false);
	const pausedCandidate = $derived(
		snapshot?.job.state === 'paused' &&
			Boolean(snapshot.job.runId) &&
			recovery?.resumeFilename === snapshot.job.filename
	);
	const reviewIdentity = $derived(
		`${recovery?.id}:${snapshot?.job.runId}:${snapshot?.job.filename}`
	);
	$effect(() => {
		void reviewIdentity;
		void open;
		pausedConfirmed = false;
	});
	const printerReady = $derived(
		!safetyReason(snapshot?.safety) &&
			snapshot?.connection === 'connected' &&
			snapshot.klippy === 'ready' &&
			snapshot.telemetryReady &&
			snapshot.motion.busy === false &&
			!snapshot.motion.calibration
	);
	const ready = $derived(
		printerReady &&
			(['standby', 'complete', 'cancelled', 'error'].includes(snapshot?.job.state ?? '') ||
				(pausedCandidate && pausedConfirmed))
	);

	let open = $state(false),
		busy = $state(false),
		failure = $state('');
	async function recover() {
		if (!recovery || busy || !ready) return;
		busy = true;
		failure = '';
		try {
			await recoverLiveAction({
				id: recovery.id,
				confirmed: true,
				...(pausedCandidate && pausedConfirmed && snapshot?.job.runId
					? { pausedJob: { filename: snapshot.job.filename, runId: snapshot.job.runId } }
					: {})
			});
			open = false;
		} catch (cause) {
			failure =
				cause && typeof cause === 'object' && 'body' in cause
					? String((cause.body as { message?: string }).message ?? 'Recovery failed.')
					: 'Recovery could not be verified. Please try again.';
		} finally {
			busy = false;
		}
	}
</script>

{#snippet review()}
	{#if inline}<h2>Confirm the printer is stopped</h2>{:else}<Dialog.Title>
			Is the printer stopped?
		</Dialog.Title><Dialog.Description>
			Check the printer before restoring controls.
		</Dialog.Description>{/if}
	<p>
		Check the printer in person or on camera. Confirm that movement has stopped and the heater
		targets are appropriate.
	</p>
	{#if pausedCandidate}<label class="paused-review">
			<input type="checkbox" bind:checked={pausedConfirmed} disabled={!printerReady || busy} /> I
			have verified this is the same paused print and movement has stopped.
		</label>
		<p>
			The previous Resume outcome stays unknown. Unlocking leaves the print paused and does not send
			another Resume. Check printer messages and any purged material before continuing.
		</p>{/if}
	{#if pausedCandidate && !printerReady}<p>
			Waiting for a connected, idle printer before you can confirm this paused print. Current print
			data is retained.
		</p>{/if}
	{#if !ready && !pausedCandidate}<p>
			{#if snapshot?.connection === 'connected' && snapshot.telemetryReady && ['printing', 'paused'].includes(snapshot.job.state)}
				The printer reports an active job. Stop it before unlocking controls.
			{:else}
				Waiting for a connected, idle printer before you can unlock controls.
			{/if}
		</p>{/if}
	{#if inline && snapshot}
		<p>
			{snapshot.connection === 'connected' && snapshot.telemetryReady
				? 'Heater targets'
				: 'Last reported heater targets'} · Bed {snapshot.heaters.bed.target === null
				? 'unknown'
				: `${snapshot.heaters.bed.target}°C`}
			· Nozzle {snapshot.heaters.nozzle.target === null
				? 'unknown'
				: `${snapshot.heaters.nozzle.target}°C`}
		</p>
	{/if}
	{#if corrections}<div class="recovery-actions">{@render corrections()}</div>{/if}
	{#if failure}<p role="alert">{failure}</p>{/if}
	<div class="recovery-actions">
		{#if !inline}<button
				class="button secondary"
				disabled={busy}
				onclick={() => {
					open = false;
				}}
			>
				Keep controls locked
			</button>{/if}<button class="button primary" disabled={busy || !ready} onclick={recover}>
			{busy ? 'Checking printer…' : 'Printer checked · unlock controls'}
		</button>
	</div>
{/snippet}

{#if recovery}
	<aside class="live-recovery" class:inline role="status">
		{#if !inline}<div>
				<strong>Check the printer before continuing</strong>
				<p>{recovery.message}</p>
			</div>{/if}
		{#if page.data.user?.role === 'owner'}
			{#if inline}{@render review()}{:else}<Dialog.Root bind:open>
					<Dialog.Trigger class="button secondary">Review recovery</Dialog.Trigger>
					<Dialog.Portal>
						<Dialog.Overlay class="recovery-overlay" /><Dialog.Content
							class="recovery-dialog"
							onEscapeKeydown={(event) => {
								if (busy) event.preventDefault();
							}}
							onInteractOutside={(event) => {
								if (busy) event.preventDefault();
							}}
						>
							{@render review()}
						</Dialog.Content>
					</Dialog.Portal>
				</Dialog.Root>{/if}
		{/if}
	</aside>
{/if}

<style>
	.live-recovery.inline {
		display: block;
		margin: 0;
		border: 0;
		padding: 0;
	}
	.paused-review {
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
		margin: 1rem 0;
	}
	.paused-review input {
		margin-top: 0.2rem;
	}
	.live-recovery {
		display: flex;
		gap: 1rem;
		align-items: center;
		justify-content: space-between;
		margin: 1rem;
		padding: 1rem;
		border: 1px solid var(--muted);
		border-radius: 12px;
		background: var(--surface);
	}
	p {
		margin-top: 0.5rem;
	}
	:global(.recovery-overlay) {
		position: fixed;
		inset: 0;
		z-index: 100;
		background: #080b18b3;
	}
	:global(.recovery-dialog) {
		position: fixed;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		z-index: 101;
		width: min(560px, calc(100vw - 32px));
		max-height: calc(100dvh - 32px);
		overflow: auto;
		padding: 1.5rem;
		border-radius: 16px;
		background: var(--surface);
		border: 1px solid var(--muted);
	}
	.recovery-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		margin-top: 1.5rem;
	}
	@media (max-width: 540px) {
		.live-recovery {
			align-items: stretch;
			flex-direction: column;
		}
		.recovery-actions {
			flex-direction: column;
		}
	}
</style>
