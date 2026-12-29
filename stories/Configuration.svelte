<script lang="ts">
	import Configuration from '../src/routes/configuration/+page.svelte';
	import { page, configurationDocument } from '../.storybook/transport.js';

	const document = configurationDocument();
	const data = { ...page.data, files: [document], document, issue: null };
</script>

<svelte:boundary>
	<Configuration {data} />
	{#snippet pending()}Loading configuration…{/snippet}
</svelte:boundary>
