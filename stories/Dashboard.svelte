<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createPreferences, providePreferences } from '#lib/client/preferences.svelte.js';
	import Overview from '../src/routes/+page.svelte';
	import { page } from '../.storybook/transport.js';

	const preferences = createPreferences(page.data.user.id);
	providePreferences(preferences);
	onDestroy(preferences.destroy);
</script>

<svelte:boundary>
	<Overview data={page.data} />
	{#snippet pending()}Loading overview…{/snippet}
</svelte:boundary>
