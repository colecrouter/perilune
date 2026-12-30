<script lang="ts">
	import { liveQuery } from '#lib/client/live-query.js';
	import AppShell from '#lib/components/AppShell.svelte';
	import IdleFilamentControls from '#lib/components/IdleFilamentControls.svelte';
	import MotionControls from '#lib/components/MotionControls.svelte';
	import { liveConnection } from '#lib/client/live-connection.svelte.js';
	import { onMount } from 'svelte';
	import { getPrinter, reconcilePrinterAction, submitAction } from '../printer.remote.js';
	let { data } = $props();
	const printer = liveQuery(getPrinter);
	const initial = $derived(data.initial!.printer);
	const updates = liveConnection(() => printer.connected);
	onMount(() => {
		void Promise.resolve(printer).catch(() => {});
	});
	const snapshot = $derived(printer.current ?? initial);
</script>

<svelte:head><title>Printer controls · Perilune</title></svelte:head>
<AppShell {snapshot} active="Controls">
	<div class="controls-page page-frame serif">
		<header>
			<h1>Printer controls</h1>
			{#if data.user && data.user.role !== 'viewer'}
				<nav class="filament-links" aria-label="Filament controls">
					<a href="#idle-filament-heading">Feed or retract</a>
					<a href="/filament">Filament-change setup →</a>
				</nav>
			{/if}
		</header>
		{#key data.user?.id}
			<MotionControls
				{snapshot}
				transportConnected={updates.available}
				canOperate={data.user?.role !== 'viewer'}
				accountId={data.user?.id}
				onSubmit={(command, id) => submitAction({ id, command, accountId: data.user!.id })}
				onCheckReceipt={(id) => reconcilePrinterAction({ id, accountId: data.user!.id })}
			/>
			{#if data.user && data.user.role !== 'viewer'}
				<IdleFilamentControls
					{snapshot}
					connected={updates.available}
					accountId={data.user.id}
					onSubmit={(command) =>
						submitAction({ id: command.runId, command, accountId: data.user!.id })}
					onCheckReceipt={(id) => reconcilePrinterAction({ id, accountId: data.user!.id })}
				/>
			{/if}
		{/key}
	</div>
</AppShell>

<style>
	.controls-page {
		--page-content-max: 75rem;
	}
	header {
		margin-bottom: 1.5rem;
	}
	.filament-links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
	}
</style>
