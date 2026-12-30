<script lang="ts">
	import { isHttpError } from '@sveltejs/kit';
	import { onMount, untrack } from 'svelte';
	import {
		extrusionActive,
		extrusionReason,
		type ExtrusionCommand
	} from '#lib/domain/extrusion.js';
	import type { ActionRecord, PrinterSnapshot } from '#lib/domain/printer.js';
	import ManualExtrusionControls from './ManualExtrusionControls.svelte';

	type Feed = Extract<ExtrusionCommand, { type: 'extrusionFeed' }>;
	let {
		snapshot,
		connected,
		accountId,
		onSubmit,
		onCheckReceipt
	}: {
		snapshot: PrinterSnapshot;
		connected: boolean;
		accountId: string;
		onSubmit: (command: Feed) => Promise<ActionRecord>;
		onCheckReceipt: (id: string) => Promise<ActionRecord>;
	} = $props();
	const storageKey = untrack(() => `perilune:filament-move:${accountId}`);
	let confirmed = $state(false);
	let busy = $state(false);
	let ready = $state(false);
	let id = $state<string>();
	let reply = $state.raw<ActionRecord>();
	let failure = $state('');
	const observed = $derived(snapshot.actions.find((action) => action.id === id));
	const receipt = $derived(
		observed &&
			(!reply ||
				observed.reviewedAt ||
				(!reply.reviewedAt && observed.status !== 'queued' && observed.status !== 'sending'))
			? observed
			: reply
	);
	const reason = $derived(
		!connected
			? 'Wait for the panel to reconnect.'
			: snapshot.mode === 'moonraker' && !snapshot.liveFilament
				? 'Live filament movement is disabled.'
				: extrusionActive(snapshot.extrusion)
					? 'An extrusion move or measurement is active.'
					: extrusionReason(snapshot)
	);
	const disabled = $derived(Boolean(reason || busy || id || !ready || !confirmed));

	onMount(() => {
		try {
			id = sessionStorage.getItem(storageKey) ?? undefined;
			ready = true;
		} catch {
			failure = 'Allow site storage and reload to check for unfinished filament moves.';
		}
	});

	function finish() {
		try {
			if (sessionStorage.getItem(storageKey) === id) sessionStorage.removeItem(storageKey);
			id = undefined;
		} catch {
			failure = 'Allow site storage and reload to finish checking the filament move.';
		}
	}

	$effect(() => {
		if (
			!busy &&
			id &&
			receipt &&
			(receipt.status === 'completed' || receipt.status === 'failed' || receipt.reviewedAt)
		) {
			reply = receipt;
			finish();
		}
	});

	async function move(distance: Feed['distance']) {
		if (disabled) return;
		const runId = crypto.randomUUID();
		try {
			sessionStorage.setItem(storageKey, runId);
		} catch {
			failure = 'Allow site storage before moving filament.';
			return;
		}
		id = runId;
		reply = undefined;
		failure = '';
		confirmed = false;
		busy = true;
		try {
			reply = await onSubmit({ type: 'extrusionFeed', runId, distance, confirmed: true });
		} catch (cause) {
			if (isHttpError(cause) && [400, 401, 403, 404, 409, 413, 422].includes(cause.status)) {
				failure = cause.body.message;
				finish();
			}
		} finally {
			busy = false;
		}
	}

	async function checkReceipt() {
		if (!id || busy || !connected) return;
		busy = true;
		failure = '';
		try {
			reply = await onCheckReceipt(id);
		} catch (cause) {
			failure = isHttpError(cause)
				? cause.body.message
				: 'Could not check the filament move receipt.';
		} finally {
			busy = false;
		}
	}
</script>

<section class="panel" aria-labelledby="idle-filament-heading">
	<h2 id="idle-filament-heading" tabindex="-1">Filament</h2>
	{#if reason}<p role="status">{reason}</p>{/if}
	<label>
		<input type="checkbox" bind:checked={confirmed} />
		Filament is loaded and can feed freely, and the nozzle has clearance.
	</label>
	<ManualExtrusionControls {disabled} onMove={move} />
	{#if failure}<p role="alert">{failure}</p>{/if}
	{#if receipt}
		<p role="status">Filament move receipt: {receipt.status}. {receipt.message ?? ''}</p>
	{:else if id}
		<p role="status">
			{busy
				? 'Submitting filament move…'
				: 'Submission is unconfirmed. Check the receipt before another move.'}
		</p>
	{/if}
	{#if id && receipt?.status === 'unknown'}
		{#if snapshot.mode === 'moonraker'}
			<p>An owner must check the printer before restoring controls.</p>
			<a href="/recovery">Review printer recovery</a>
		{:else}
			<button
				type="button"
				class="button secondary"
				disabled={busy || !connected || snapshot.connection !== 'connected'}
				onclick={() => {
					reply = receipt;
					finish();
				}}
			>
				I checked the simulator state
			</button>
		{/if}
	{/if}
	{#if id && (receipt?.status !== 'unknown' || snapshot.mode === 'moonraker')}
		<button
			type="button"
			class="button secondary"
			disabled={busy || !connected}
			onclick={checkReceipt}
		>
			Check receipt
		</button>
	{/if}
</section>

<style>
	section {
		margin-top: 1.5rem;
	}
</style>
