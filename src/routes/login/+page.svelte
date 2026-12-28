<script lang="ts">
	import AccountEntry from '#lib/components/AccountEntry.svelte';
	import { page } from '$app/state';
	let { data } = $props();
</script>

<AccountEntry
	mode="login"
	signedIn={Boolean(data.user)}
	reauthenticate={page.url.searchParams.get('reauth') === '1'}
/>
