<script lang="ts">
	import AppShell from '#lib/components/AppShell.svelte';
	import ConsoleWorkspace from '#lib/components/ConsoleWorkspace.svelte';
</script>

<svelte:head><title>Macros & console · Perilune</title></svelte:head>
<AppShell active="Console"
	><div class="page page-frame serif">
		<header>
			<h1>Macros & console</h1>
		</header>
		<ConsoleWorkspace />
	</div></AppShell
>

<style>
	header {
		margin-bottom: 1.5rem;
	}
</style>
