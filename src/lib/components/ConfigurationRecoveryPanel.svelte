<script lang="ts">
	import { tick } from 'svelte';
	import { isHttpError } from '@sveltejs/kit';
	import { snapshotExport } from '#lib/client/configuration-snapshot.js';
	import {
		mayReviewRepair,
		type ConfigApplication,
		type ConfigRecovery
	} from '#lib/domain/config-application.js';
	import type { ConfigDocument } from '#lib/domain/configuration.js';

	let {
		recovery,
		compact = false,
		embedded = false,
		networkFailure = '',
		onCheck,
		onReadCurrent,
		onAcceptExternal,
		onRestore,
		onDownload,
		onRefresh
	}: {
		recovery: ConfigRecovery | null;
		compact?: boolean;
		embedded?: boolean;
		networkFailure?: string;
		onCheck: () => Promise<void>;
		onReadCurrent: (path: string) => Promise<ConfigDocument>;
		onAcceptExternal: (version: string) => Promise<void>;
		onRestore: () => Promise<void>;
		onDownload: (side: 'before' | 'after') => Promise<void>;
		onRefresh?: () => Promise<void>;
	} = $props();

	const application = $derived(recovery?.application);
	const canRestore = $derived(
		application &&
			recovery?.enabled &&
			!networkFailure &&
			application.outcomeReason !== 'external-edit' &&
			(application.phase === 'ready' || application.phase === 'error') &&
			(application.mode === 'revert'
				? application.phase === 'error'
				: application.mode !== 'discard' && application.writeVerified)
	);
	// Let the owner toggle exports freely while the same result is being polled.
	const snapshotId = $derived(application?.id);
	const externalEdit = $derived(
		application?.phase === 'unknown' && application.outcomeReason === 'external-edit'
	);
	const manualReview = $derived(!!application && mayReviewRepair(application) && !networkFailure);
	const primaryRestore = $derived(canRestore && application?.phase !== 'ready' && !manualReview);
	const unsent = $derived(application?.outcomeReason === 'not-dispatched');
	const resolved = $derived(application?.phase === 'ready' || application?.phase === 'reviewed');
	let filesOpen = $state(false);
	$effect(() => {
		if (snapshotId) filesOpen = externalEdit;
	});
	const attention = $derived(application?.phase === 'error' || application?.phase === 'unknown');
	const revision = $derived(
		application
			? JSON.stringify([
					application.id,
					application.path,
					application.mode,
					application.phase,
					application.updatedAt,
					canRestore
				])
			: ''
	);
	let review = $state<{ document: ConfigDocument; revision: string } | null>(null);
	let reviewed = $state(false);
	const current = $derived(review?.revision === revision && manualReview ? review.document : null);
	const restoreOffered = $derived(canRestore && !current && (primaryRestore || filesOpen));
	let confirmedFor = $state('');
	const confirmed = $derived(restoreOffered && revision === confirmedFor);
	$effect(() => {
		if (!current) {
			reviewed = false;
			review = null;
		}
	});
	let busy = $state<
		'check' | 'restore' | 'before' | 'after' | 'refresh' | 'review' | 'accept' | null
	>(null);
	let retryFailed = $state(false);
	let failure = $state('');
	let failedRevision = $state('');
	let panel = $state<HTMLElement>();
	// A closed disclosure or changed recovery state requires fresh consent.
	$effect(() => {
		if (!restoreOffered || confirmedFor !== revision) confirmedFor = '';
	});
	$effect(() => {
		if (!networkFailure) retryFailed = false;
	});

	function heading(record: ConfigApplication) {
		switch (record.phase) {
			case 'queued':
			case 'writing':
				if (record.mode === 'revert') return 'Restoring configuration';
				if (record.mode === 'discard') return 'Discarding pending settings';
				return 'Applying configuration';
			case 'restarting':
				return 'Restarting Klipper';
			case 'reviewed':
				return 'External repair reviewed';
			case 'unknown':
				return 'Configuration outcome unknown';
			case 'error':
				if (record.outcomeReason === 'not-dispatched')
					return record.mode === 'revert'
						? 'Restore wasn’t sent'
						: 'Configuration change wasn’t sent';
				if (mayReviewRepair(record)) return 'Review the saved configuration';
				if (record.diagnostic) return 'Klipper couldn’t start';
				return record.mode === 'revert'
					? 'Restore needs attention'
					: 'Configuration needs attention';
			case 'ready':
				if (record.mode === 'revert') return 'Configuration restored';
				if (record.mode === 'discard') return 'Pending settings discarded';
				return 'Configuration applied';
		}
	}

	function description(record: ConfigApplication) {
		switch (record.phase) {
			case 'queued':
				return 'Checking the printer and saved file before making changes.';
			case 'writing':
				return record.mode === 'discard'
					? 'Preparing to restart without changing the saved file.'
					: 'Saving the configuration before restarting Klipper.';
			case 'restarting':
				return 'Waiting for the printer to reconnect and checking the saved file.';
			case 'reviewed':
				return 'Klipper was ready at review. The original restart remains unverified. Both snapshots are still available.';
			case 'unknown':
				if (!compact && record.outcomeReason === 'external-edit')
					return record.diagnostic
						? 'The saved file differs from both snapshots. Resolve the Klipper error and check again.'
						: 'The saved file differs from both snapshots. If you repaired it outside Perilune, review the current file to finish recovery.';
				if (!compact && record.outcomeReason === 'pending-settings')
					return 'Some pending settings may remain. Check the printer before making more changes.';
				return 'Check the printer and saved file before trying again.';
			case 'error': {
				if (!record.diagnostic && record.outcomeReason === 'previous-file')
					return 'The previous file is saved. If you restored it yourself, review it to finish recovery.';
				if (!record.diagnostic && record.outcomeReason === 'submitted-file')
					return 'The submitted file is saved. If you restarted Klipper yourself, review the file to finish recovery.';
				const firstLine = record.diagnostic?.trim().split(/\r?\n/, 1)[0];
				if (!firstLine) return record.message;
				if (compact) return 'Review the startup error and recovery options.';
				return firstLine.length > 140 ? firstLine.slice(0, 140) + '…' : firstLine;
			}
			case 'ready':
				if (record.mode === 'discard') return 'The saved file is unchanged.';
				return record.mode === 'revert'
					? 'Klipper started with the restored file.'
					: 'Klipper started with the reviewed file.';
		}
	}

	async function run(kind: NonNullable<typeof busy>) {
		if (
			busy ||
			(kind === 'restore' && !confirmed) ||
			(kind === 'accept' && (!current || !reviewed))
		)
			return;
		const requestRevision = revision;
		busy = kind;
		confirmedFor = '';
		failure = '';
		try {
			if (kind === 'review') {
				if (!application || !manualReview) return;
				const document = await onReadCurrent(application.path);
				if (requestRevision !== revision || networkFailure) return;
				review = { document, revision: requestRevision };
				await tick();
				panel?.querySelector<HTMLElement>('.external-review pre')?.focus();
			} else if (kind === 'restore' || kind === 'check' || kind === 'accept') {
				const version = current?.version;
				if (kind === 'accept') {
					if (!version) return;
					reviewed = false;
					await onAcceptExternal(version);
				} else {
					review = null;
					if (kind === 'restore') await onRestore();
					else await onCheck();
				}
				await tick();
				// Keep the result in view when the action button disappears, unless the owner moved on.
				if (
					panel &&
					(document.activeElement === document.body || panel.contains(document.activeElement))
				) {
					panel.focus({ preventScroll: true });
					panel.scrollIntoView({ block: 'start' });
				}
			} else if (kind === 'refresh') {
				retryFailed = false;
				await onRefresh?.();
				await tick();
				retryFailed = !!networkFailure;
			} else await onDownload(kind);
		} catch (cause) {
			if (kind === 'accept') review = null;
			failedRevision = requestRevision;
			failure = isHttpError(cause)
				? cause.body.message
				: cause instanceof Error && !(cause instanceof TypeError)
					? cause.message
					: 'Connection interrupted. Refresh the recovery status before trying again.';
			if (kind === 'accept') {
				await tick();
				panel?.focus();
			}
		} finally {
			busy = null;
		}
	}
</script>

{#snippet restore()}
	<div class="restore">
		<label>
			<input
				type="checkbox"
				checked={confirmed}
				onchange={(e) => (confirmedFor = e.currentTarget.checked ? revision : '')}
				disabled={!!busy}
			/>
			<span>
				Restore the snapshot and restart Klipper. Unsaved calibration changes may be lost.
			</span>
		</label>
		<button
			type="button"
			class="button"
			class:danger={confirmed}
			class:danger-outline={!confirmed}
			aria-busy={busy === 'restore'}
			disabled={!!busy || !confirmed}
			onclick={() => run('restore')}
		>
			{application?.mode === 'revert' ? 'Retry restore and restart' : 'Revert changes and restart'}
		</button>
	</div>
{/snippet}

{#snippet check()}
	<button
		type="button"
		class="button"
		class:primary={!canRestore && !manualReview}
		class:subtle={canRestore || manualReview}
		aria-busy={busy === 'check'}
		disabled={!!busy}
		onclick={() => run('check')}
	>
		{busy === 'check' ? 'Checking…' : 'Check printer and saved settings'}
	</button>
{/snippet}

{#if networkFailure || (application && (!compact || (!resolved && !unsent)))}
	<section
		bind:this={panel}
		id={compact || embedded ? undefined : 'configuration-recovery'}
		class="recovery"
		class:compact
		class:complete={resolved && !networkFailure}
		class:attention={attention || !!networkFailure}
		aria-label="Configuration recovery"
		tabindex="-1"
		onfocusout={(event) => {
			// Moving to the editor or another part of the page ends this confirmation.
			const next = event.relatedTarget;
			if (next instanceof Node && !event.currentTarget.contains(next)) {
				confirmedFor = '';
				reviewed = false;
			}
		}}
	>
		<div class="overview">
			<div class="copy" aria-live="polite" aria-atomic="true">
				{#if networkFailure}
					<h2>Recovery status unavailable</h2>
					<p>{networkFailure}</p>
				{:else if application}
					<h2>{heading(application)}</h2>
					<p>{description(application)}</p>
					{#if !compact && application.phase === 'error' && application.diagnostic && !canRestore}
						<p>
							{application.mode === 'discard'
								? 'Discarding pending settings leaves the saved file unchanged.'
								: !recovery?.enabled
									? 'Restoring files is disabled on this server. Export the snapshots to compare them.'
									: 'Check which version was saved before restoring a file.'}
						</p>
					{/if}
					{#if !compact}<p class="file">
							{#if attention && !embedded}
								<a
									href={`/configuration?file=${encodeURIComponent(application.path)}#configuration-editor`}
									aria-label={`Open ${application.path} in the editor`}
								>
									{application.path}
								</a>
							{:else}{application.path}{/if}
							· {new Date(application.updatedAt).toLocaleString()}
						</p>{/if}
				{/if}
			</div>
			{#if networkFailure}
				{#if onRefresh}
					<div class="refresh">
						<button
							type="button"
							class="button secondary"
							aria-busy={busy === 'refresh'}
							disabled={!!busy}
							onclick={() => run('refresh')}
						>
							Refresh recovery status
						</button>
						<p class="muted" role="status">
							{busy === 'refresh'
								? 'Checking for the latest recovery status…'
								: retryFailed
									? 'Recovery status is still unavailable. Try again after reconnecting.'
									: ''}
						</p>
					</div>
				{/if}
			{:else if compact}
				<a class="button primary" href="/configuration#configuration-recovery">
					Open configuration recovery →
				</a>
			{:else if !embedded && (application?.phase === 'reviewed' || (application?.phase === 'ready' && application.mode === 'revert'))}
				<a class="button primary" href="/">Back to Overview</a>
			{:else if attention && !current && (!unsent || primaryRestore)}
				{#if primaryRestore}
					{@render restore()}
				{:else}
					<div class="verify">
						{#if manualReview}
							<button
								type="button"
								class="button primary"
								disabled={!!busy}
								aria-busy={busy === 'review'}
								onclick={() => run('review')}
							>
								{busy === 'review' ? 'Reading file…' : 'Review current file'}
							</button>
						{/if}
						{@render check()}
						<p class="muted">Checking won’t change files or restart Klipper.</p>
					</div>
				{/if}
			{/if}
		</div>

		{#if failure && failedRevision === revision}<p class="failure" role="alert">{failure}</p>{/if}
		{#if current && !compact}
			<div class="external-review">
				<h3>Current saved file · {current.path}</h3>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the entire saved file.) -->
				<pre tabindex="0" role="region" aria-label="Current saved file">{current.text}</pre>
				<label>
					<input type="checkbox" bind:checked={reviewed} disabled={!!busy} />
					I reviewed this file and verified the repair on the printer.
				</label>
				<p class="muted">
					Perilune will recheck the file and printer before releasing controls. This won’t write a
					file or restart Klipper.
				</p>
				<button
					type="button"
					class="button primary"
					aria-busy={busy === 'accept'}
					disabled={!!busy || !reviewed}
					onclick={() => run('accept')}
				>
					{busy === 'accept' ? 'Finishing…' : 'Finish recovery'}
				</button>
				<button
					type="button"
					class="button subtle"
					disabled={!!busy}
					onclick={() => (review = null)}
				>
					Cancel review
				</button>
			</div>
		{/if}
		{#if application && !compact}
			<div class="options">
				{#if application.diagnostic}
					<details>
						<summary>Full Klipper diagnostic</summary>
						<!-- svelte-ignore a11y_no_noninteractive_tabindex (The complete diagnostic may need keyboard scrolling.) -->
						<pre
							tabindex="0"
							role="region"
							aria-label="Klipper startup diagnostic">{application.diagnostic}</pre>
					</details>
				{/if}
				<details bind:open={filesOpen}>
					<summary>Saved files & recovery</summary>
					{#if application.phase === 'unknown' && !externalEdit}<p>{application.message}</p>{/if}
					<p class="muted">
						{#if application.mode === 'revert'}
							The pre-restore file is the copy saved before this restore.
							{#if application.phase !== 'ready' || !application.writeVerified}
								The restore target is the version selected for recovery.
							{/if}
						{:else}
							The previous file is the recovery copy. The reviewed file is the proposed version.
						{/if}
						Exporting leaves the printer unchanged.
					</p>
					<div class="exports">
						<button
							type="button"
							class="button secondary"
							disabled={!!busy}
							onclick={() => run('before')}
						>
							{snapshotExport(application, 'before').label}
						</button>
						<button
							type="button"
							class="button secondary"
							disabled={!!busy}
							onclick={() => run('after')}
						>
							{snapshotExport(application, 'after').label}
						</button>
					</div>
					{#if canRestore && !primaryRestore && !current}{@render restore()}{/if}
				</details>
				{#if primaryRestore && !unsent}{@render check()}{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.recovery {
		container-type: inline-size;
		scroll-margin-top: 1rem;
		padding: clamp(0.9rem, 2vw, 1.25rem);
		margin: 0 0 1.25rem;
		border: 1px solid var(--border);
		border-inline-start: 4px solid var(--accent);
		border-radius: 0.8rem;
		background: var(--surface);
		overflow-wrap: anywhere;
	}
	.attention {
		border-inline-start-color: var(--danger);
	}
	.compact {
		margin: 1rem clamp(1rem, 3vw, 2.5rem) 0;
	}
	.overview {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 1.5rem;
	}
	.copy {
		flex: 1 1 0;
		min-width: 0;
	}
	.recovery h2 {
		font-family: 'Newsreader Variable', Georgia, serif;
		font-size: 1.5rem;
		line-height: 1.15;
	}
	p {
		margin: 0.35rem 0 0;
		font-size: 0.9rem;
	}
	.file,
	.muted {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.restore,
	.verify {
		display: grid;
		max-width: 23rem;
		gap: 0.65rem;
	}
	.verify p {
		margin: 0;
	}
	.external-review {
		margin-top: 1rem;
	}
	.external-review .button,
	.external-review pre {
		margin-top: 0.75rem;
	}
	.refresh {
		max-width: 18rem;
	}
	.refresh p:empty {
		margin: 0;
	}
	label {
		display: flex;
		align-items: start;
		gap: 0.6rem;
		font-size: 0.875rem;
		cursor: pointer;
	}
	input {
		flex: none;
		width: 1.125rem;
		height: 1.125rem;
		margin: 0.1rem 0 0;
	}
	.button {
		max-width: 100%;
		white-space: normal;
		text-align: center;
	}
	.restore .button {
		/* Keep the text and background in sync when confirmation changes. */
		transition: none;
	}
	.restore .button:disabled {
		opacity: 1;
		background: var(--canvas);
		color: var(--muted);
		border-color: var(--border);
	}
	.failure {
		color: var(--danger);
		margin-top: 0.75rem;
	}
	.options,
	.exports {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem 1.25rem;
	}
	.options {
		margin-top: 1rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--border);
	}
	.exports {
		margin-block: 0.75rem;
		gap: 0.5rem;
	}
	.options > .button {
		margin-inline-start: auto;
	}
	details {
		min-width: 0;
	}
	details[open] {
		flex-basis: 100%;
	}
	summary {
		min-height: 44px;
		align-content: center;
		cursor: pointer;
		font-size: 0.85rem;
		font-weight: 550;
		color: var(--accent);
	}
	pre {
		max-height: min(18rem, 40dvh);
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		padding: 0.75rem;
		margin: 0 0 0.75rem;
		background: var(--canvas);
		border-radius: 0.5rem;
		font-size: 0.8rem;
	}
	.complete {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
	.complete .options {
		margin-top: 0;
		padding: 0;
		border-top: 0;
	}
	.complete .options:has(details[open]) {
		flex-basis: 100%;
	}
	@container (max-width: 38rem) {
		.overview,
		.options {
			flex-direction: column;
			align-items: stretch;
			gap: 0.75rem;
		}
		.options {
			gap: 0;
		}
		.options > .button {
			margin-inline-start: 0;
		}
		.restore,
		.verify,
		.refresh {
			max-width: none;
		}
		.refresh .button {
			width: 100%;
		}
	}
</style>
