<script lang="ts">
	import ActionForm from './ActionForm.svelte';
	import type { ActionRecord } from '#lib/domain/printer.js';
	import { onMount, untrack } from 'svelte';
	import { heaterState } from '#lib/domain/temperature.js';
	import Icon from './Icon.svelte';
	let {
		heater,
		current,
		target,
		pending,
		readOnly = false,
		accountId,
		progressive = false,
		available = true,
		receipts,
		onSet
	}: {
		heater: 'nozzle' | 'bed';
		current: number | null;
		target: number | null;
		pending: boolean;
		readOnly?: boolean;
		available?: boolean;
		receipts?: ActionRecord[];
		onSet: (target: number) => Promise<void>;
	} & (
		| { progressive: true; accountId: string }
		| { progressive?: false; accountId?: never }
	) = $props();
	// A draft belongs to this input, not to the incoming printer snapshot.
	let enhanced = $state(false);
	onMount(() => {
		enhanced = true;
	});
	let draft = $state(untrack(() => target));
	let error = $state('');
	let dirty = $state(false);
	let submitting = $state(false);
	let submittedTarget = $state<number | null>(null);
	$effect(() => {
		if (
			submittedTarget !== null &&
			target === submittedTarget &&
			draft === submittedTarget &&
			!pending
		) {
			dirty = false;
			submittedTarget = null;
		}
		if (!dirty) draft = target;
	});
	const unchanged = $derived(available && target !== null && draft === target);
	const alreadyOff = $derived(available && target === 0);
	const hintId = $props.id();
	const hint = $derived(
		alreadyOff && unchanged
			? 'Target off. The heater may still be cooling.'
			: unchanged
				? `Target already set to ${target}°C.`
				: undefined
	);
	const retained = $derived(!available && (current !== null || target !== null));
	const thermalState = $derived(retained ? 'Last known' : heaterState(current, target, available));
	const title = $derived(heater === 'bed' ? 'Bed' : 'Nozzle');
	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		submitting = true;
		try {
			const value = draft ?? 0;
			await onSet(value);
			submittedTarget = value;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not set temperature';
		} finally {
			submitting = false;
		}
	}
</script>

<div class="heater">
	{#if hint}<span id={hintId} hidden>{hint}</span>{/if}
	<div class="heater-reading" class:retained>
		<Icon name={heater} size={28} />
		<div>
			<span class="muted">{title}</span><strong>
				{current?.toFixed(0) ?? '—'}<span class="unit"> °C</span>
			</strong><small class="thermal-state">{thermalState}</small><small>
				Target {target === null ? '—' : `${target}°C`}
			</small>
		</div>
	</div>
	{#if progressive}<div class="heater-controls">
			<ActionForm
				accountId={accountId ?? ''}
				{receipts}
				fields={{ intent: 'temperature', heater }}
				onAccepted={(_, submitted) => {
					submittedTarget = Number(submitted.target);
				}}
			>
				{#snippet children({ pending: submitting, uncertain, name })}
					<label for={`${heater}-target`}>Target (°C)</label>
					<div class="heater-input">
						<input
							id={`${heater}-target`}
							name={name('target')}
							aria-label={`${title} target`}
							aria-describedby={hint ? hintId : undefined}
							type="number"
							min="0"
							max={heater === 'bed' ? 120 : 300}
							step="1"
							required
							bind:value={
								() => draft,
								(value) => {
									draft = value;
									dirty = true;
								}
							}
						/><button
							class="button primary"
							title={hint}
							disabled={pending ||
								readOnly ||
								!available ||
								submitting ||
								uncertain ||
								(enhanced && unchanged)}
						>
							{readOnly ? 'Read-only' : 'Set'}
						</button>
					</div>
				{/snippet}
			</ActionForm>
			<ActionForm
				accountId={accountId ?? ''}
				{receipts}
				fields={{ intent: 'temperature', heater, target: '0' }}
				onAccepted={(_, submitted) => {
					if (String(draft ?? '') === submitted.previousDraft) {
						draft = 0;
						dirty = true;
					}
					submittedTarget = 0;
				}}
			>
				{#snippet children({ pending: submitting, uncertain, name })}<input
						type="hidden"
						name={name('previousDraft')}
						value={draft ?? ''}
					/><button
						class="button secondary"
						title={alreadyOff ? hint : undefined}
						disabled={pending || readOnly || !available || submitting || uncertain || alreadyOff}
					>
						Cool down {title.toLowerCase()}
					</button>{/snippet}
			</ActionForm>
		</div>
	{:else}
		<form onsubmit={submit}>
			<label for={`${heater}-target`}>Target (°C)</label>
			<div class="heater-input">
				<input
					id={`${heater}-target`}
					aria-label={`${title} target`}
					aria-describedby={hint ? hintId : undefined}
					type="number"
					min="0"
					max={heater === 'bed' ? 120 : 300}
					step="1"
					required
					bind:value={draft}
					oninput={() => (dirty = true)}
				/><button
					class="button primary"
					disabled={pending || readOnly || !available || submitting || unchanged}
					title={hint}
					type="submit"
				>
					{readOnly ? 'Read-only' : 'Set'}
				</button>
			</div>
			<button
				class="button secondary"
				type="button"
				disabled={pending || readOnly || !available || submitting || alreadyOff}
				title={alreadyOff ? hint : undefined}
				onclick={async () => {
					error = '';
					submitting = true;
					try {
						await onSet(0);
						draft = 0;
						dirty = true;
						submittedTarget = 0;
					} catch (cause) {
						error = cause instanceof Error ? cause.message : 'Could not cool down';
					} finally {
						submitting = false;
					}
				}}
			>
				Cool down {title.toLowerCase()}
			</button>
		</form>{/if}
</div>
{#if error}<p class="error-text" role="alert">{error}</p>{/if}

<style>
	.heater {
		padding-block: 0.9rem;
	}
	.heater-controls {
		min-width: 0;
		max-width: 210px;
	}
	.heater-controls :global(form) {
		width: 100%;
	}
	.heater-controls :global(form + form) {
		margin-top: 0.5rem;
	}
	.heater-controls :global(form + form .button) {
		width: 100%;
		font-size: 0.75rem;
		min-height: 44px;
		padding: 0.35rem 0.6rem;
	}
	@media (max-width: 400px) {
		.heater {
			align-items: stretch;
			flex-direction: column;
		}
		.heater-controls,
		.heater > form {
			max-width: none;
		}
		.heater-input input {
			flex: 1;
			width: 100%;
		}
	}

	.heater-reading strong {
		font-variant-numeric: tabular-nums;
		min-inline-size: 5ch;
	}
	.retained strong,
	.retained .thermal-state {
		color: var(--muted);
	}
	.thermal-state {
		min-block-size: 1.35em;
		font-size: 0.8rem;
		display: block;
		color: var(--accent);
		font-weight: 600;
	}
	form > .secondary {
		margin-top: 0.5rem;
		padding: 0.35rem 0.6rem;
		font-size: 0.75rem;
		min-height: 44px;
		width: 100%;
	}
</style>
