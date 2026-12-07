<script lang="ts">
	import { page } from '$app/state';
	import type { PrinterSnapshot } from '#lib/domain/printer.js';
	import SafetyButton from './SafetyButton.svelte';
	let {
		snapshot,
		onRecoveryPage = false
	}: { snapshot?: PrinterSnapshot; onRecoveryPage?: boolean } = $props();
	const owner = $derived(page.data.user?.role === 'owner');
	const operator = $derived(owner || page.data.user?.role === 'operator');
	const safety = $derived(snapshot?.safety);
	const active = $derived(
		safety?.actions.filter(
			(action) =>
				['queued', 'sending'].includes(action.status) ||
				(action.status === 'unknown' && !action.reviewedAt)
		) ?? []
	);
</script>

{#if snapshot && safety?.enabled && operator}
	<aside aria-label="Printer safety" class:locked={safety.halted}>
		<div class="buttons">
			<SafetyButton {snapshot} />
			{#if owner && !onRecoveryPage && !safety.halted && safety.actions.some((a) => a.status === 'unknown' && !a.reviewedAt)}<SafetyButton
					{snapshot}
					intent="review"
					label="Review safety"
				/>{/if}
		</div>
		{#if safety.halted && !onRecoveryPage}<p role="alert">
				Emergency interlock active. Ordinary controls remain locked.
				<a href="/recovery">Restore print controls →</a>
			</p>{:else if !onRecoveryPage && active.some((a) => a.status === 'unknown')}<p role="status">
				A safety outcome needs review. <a href="/recovery">Review safety outcome →</a>
			</p>{:else if !onRecoveryPage && active.length}<p role="status">
				Safety action in progress. <a href="/recovery">View progress →</a>
			</p>{/if}
	</aside>
{/if}

<style>
	aside {
		padding: 0.6rem clamp(1rem, 3vw, 2.5rem);
		border-bottom: 1px solid var(--border);
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
	}
	p {
		font-size: 0.85rem;
		margin: 0.5rem 0;
		line-height: 1.5;
	}
	.locked {
		border-color: var(--danger, #bf4343);
	}
	a {
		color: inherit;
	}
</style>
