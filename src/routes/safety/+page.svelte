<script lang="ts">
	import AppShell from '#lib/components/AppShell.svelte';
	import SafetyConfirmation from '#lib/components/SafetyConfirmation.svelte';
	import { page } from '$app/state';
	let { data, form } = $props();
	const requested = $derived(page.url.searchParams.get('intent') ?? '');
	const intent = $derived(
		['stop', 'cooldown', 'review', 'abortProbe', 'restart'].includes(requested)
			? requested
			: 'emergency'
	);
</script>

<svelte:head><title>Printer safety · Perilune</title></svelte:head>
<AppShell snapshot={data.snapshot}
	><div class="safety-page page-frame serif">
		{#if form && 'message' in form}<p role="alert">{form.message}</p>{/if}
		{#key intent}<SafetyConfirmation {intent} snapshot={data.snapshot} />{/key}
		<p><a href="/">Return to overview</a></p>
	</div></AppShell
>

<style>
	.safety-page {
		--page-content-max: 42rem;
	}
	p {
		margin: 1rem 0;
		line-height: 1.6;
	}
</style>
