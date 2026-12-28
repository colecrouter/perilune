<script lang="ts">
	import { page } from '$app/state';
	import AppShell from '#lib/components/AppShell.svelte';
	import EntryFrame from '#lib/components/EntryFrame.svelte';

	const restricted: Record<string, string> = {
		'/configuration':
			'Configuration files can contain credentials and private macros. An owner account is required to browse, edit, or export them.',
		'/console':
			'Command history and macro responses can contain private information. An operator or owner account is required.',
		'/filament': 'An operator or owner can review private printer macros and filament-change setup.'
	};
	const message = $derived(page.error?.message ?? 'Please try again.');
	// A form sent without JavaScript renders its rejection here.
	const submitted = $derived(page.url.searchParams.has('/remote'));
	const title = $derived(
		submitted && page.status < 500
			? 'Action not submitted'
			: page.status === 403 && message.startsWith('An owner account')
				? 'Owner access required'
				: page.status === 403 && message.startsWith('An operator account')
					? 'Operator access required'
					: page.status === 404
						? 'Page not found'
						: page.status < 500
							? 'Request not accepted'
							: 'Something went wrong'
	);
	const detail = $derived(
		submitted && page.status >= 500
			? 'The outcome of this request is unknown. Check the printer before trying again. Nothing will be resent automatically.'
			: (page.status === 403 && !submitted && restricted[page.url.pathname]) || message
	);
</script>

<svelte:head><title>{title} · Perilune</title></svelte:head>
{#snippet content()}
	<h1>{title}</h1>
	<p role="alert">{detail}</p>
	{#if submitted}<p>Use your browser’s Back button to return to the previous form.</p>{/if}
	<p><a href="/">{page.data.user ? 'Return to overview' : 'Return to sign in'}</a></p>
{/snippet}
{#if page.data.user}
	<AppShell active=""><div class="refusal page-frame serif">{@render content()}</div></AppShell>
{:else}<EntryFrame>{@render content()}</EntryFrame>{/if}

<style>
	.refusal {
		--page-content-max: 50rem;
	}
	p {
		margin: 1rem 0;
		line-height: 1.6;
	}
	a {
		color: var(--accent);
	}
</style>
