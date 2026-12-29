<script lang="ts">
	import { liveQuery } from '#lib/client/live-query.js';
	import { onMount } from 'svelte';
	import { liveConnection } from '#lib/client/live-connection.svelte.js';
	import { goto } from '$app/navigation';
	import { calibrationHandoff } from '#lib/client/calibration-draft.svelte.js';
	import { calculateExtrusion, type ExtrusionProposal } from '#lib/domain/extrusion.js';
	import AppShell from '#lib/components/AppShell.svelte';
	import ExtrusionWorkshop from '#lib/components/ExtrusionWorkshop.svelte';
	import type { PrinterCommand } from '#lib/domain/printer.js';
	import { getPrinter, submitAction } from '../../printer.remote.js';
	let { data } = $props();
	const dashboard = liveQuery(getPrinter);
	const initial = $derived(data.initial!.printer);
	const updates = liveConnection(() => dashboard.connected);
	onMount(() => {
		void Promise.resolve(dashboard).catch(() => {});
	});
	const snapshot = $derived(dashboard.current ?? initial);
	function reviewProposal(measurement: ExtrusionProposal) {
		if (data.user?.role !== 'owner') return;
		calibrationHandoff.proposal = {
			id: crypto.randomUUID(),
			ownerId: data.user.id,
			createdAt: Date.now(),
			source: snapshot.mode === 'simulator' ? 'simulator' : 'moonraker',
			measurement: calculateExtrusion(
				measurement.rotationDistance,
				measurement.before,
				measurement.after
			)
		};
		void goto('/configuration');
	}
	async function submit(command: PrinterCommand, id?: string) {
		return (
			await submitAction({
				accountId: data.user!.id,
				id:
					id ??
					('runId' in command && ['extrusionBegin', 'extrusionFeed'].includes(command.type)
						? command.runId
						: crypto.randomUUID()),
				command
			})
		).id;
	}
</script>

<svelte:head><title>Filament & extrusion · Perilune</title></svelte:head>
<AppShell {snapshot} active="Calibration">
	<div class="page page-frame serif">
		<header>
			<h1>Filament & extrusion</h1>
			<p class="muted">Check the distance. Understand the adjustment.</p>
		</header>
		<ExtrusionWorkshop
			{snapshot}
			connected={updates.available}
			userId={data.user?.id ?? ''}
			role={data.user?.role ?? 'viewer'}
			onSubmit={submit}
			onReviewProposal={reviewProposal}
		/>
	</div>
</AppShell>

<style>
	.page {
		--page-content-max: 76rem;
	}
	header {
		margin-bottom: 2rem;
	}
	.muted {
		color: var(--muted);
	}
</style>
