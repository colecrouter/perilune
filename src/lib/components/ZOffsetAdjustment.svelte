<script lang="ts">
	import { calibrationSteps, type CalibrationCommand } from '#lib/domain/calibration.js';

	type Increment = (typeof calibrationSteps)[number];
	type Delta = Extract<CalibrationCommand, { type: 'calibrationAdjust' }>['delta'];

	let {
		candidate,
		baseline,
		blocked,
		step = $bindable(),
		onAdjust,
		onContinue
	}: {
		candidate: number;
		baseline: number;
		blocked: boolean;
		step: Increment;
		onAdjust: (delta: Delta) => void;
		onContinue: () => void;
	} = $props();

	const change = $derived(candidate - baseline);
	const offsetLabel = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(3)} mm`;
</script>

<section class="panel adjustment" aria-labelledby="z-offset-adjustment">
	<h2 id="z-offset-adjustment">Find your clearance</h2>
	<div class="clearance">
		<div class="candidate" role="status" aria-atomic="true">
			<span>Candidate offset</span>
			<strong>{offsetLabel(candidate)}</strong>
			<small>{offsetLabel(change)} from your starting value</small>
		</div>
		<svg viewBox="0 0 320 194" role="img" aria-label="Illustration of relative nozzle clearance">
			<defs>
				<pattern id="calibration-stars" width="47" height="43" patternUnits="userSpaceOnUse">
					<circle cx="19" cy="14" r=".7" fill="currentColor" opacity=".18" />
				</pattern>
			</defs><rect width="320" height="194" rx="16" fill="url(#calibration-stars)" /><g
				style={`transform: translateY(${Math.max(-28, Math.min(28, -change * 80))}px)`}
			>
				<path d="M123 36h74v45l-25 31h-24l-25-31z" fill="var(--accent)" /><path
					d="M148 112h24l-12 13z"
					fill="var(--text)"
				/>
			</g><path
				d="M38 167h244"
				stroke="var(--muted)"
				stroke-width="6"
				stroke-linecap="round"
			/><path d="M38 181h244" stroke="var(--border)" stroke-width="2" />
		</svg>
	</div>
	<div class="controls">
		<fieldset class="increments" disabled={blocked}>
			<legend>Adjustment per click (mm)</legend>
			<div role="group" aria-label="Fine adjustment">
				{#each calibrationSteps as value}
					<button
						class:chosen={step === value}
						aria-label={`${value} mm`}
						aria-pressed={step === value}
						onclick={() => (step = value)}
					>
						{value}
					</button>
				{/each}
			</div>
		</fieldset>
		<div class="adjust-buttons">
			<button
				class="button secondary"
				disabled={blocked || candidate + step > 2}
				onclick={() => onAdjust(step)}
			>
				Z + · farther
			</button>
			<button
				class="button secondary"
				disabled={blocked || candidate - step < -2}
				onclick={() => onAdjust(-step as Delta)}
			>
				Z − · closer
			</button>
		</div>
		<p class="fine-hint">Range −2 to +2 mm.</p>
	</div>
	<div class="step-actions">
		<button class="button primary" disabled={blocked} onclick={onContinue}>
			Explore first-layer examples →
		</button>
	</div>
</section>

<style>
	.adjustment {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		gap: 0.85rem 1.5rem;
		align-items: start;
	}
	h2 {
		grid-column: 1 / -1;
		font-size: 1.8rem;
		margin: 0;
	}
	.clearance {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.55rem 0.75rem;
		border-radius: 9px;
		background: var(--accent-soft);
	}
	.candidate {
		flex: 1;
		display: grid;
		gap: 0.15rem;
	}
	.candidate strong {
		font-size: clamp(1.35rem, 4vw, 2rem);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.candidate span {
		color: var(--accent);
		font-size: 0.85rem;
	}
	.candidate small,
	.fine-hint {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.clearance svg {
		width: clamp(5rem, 35%, 10rem);
		color: var(--muted);
	}
	.increments {
		min-inline-size: 0;
		border: 0;
		padding: 0;
		margin: 0 0 0.65rem;
	}
	legend {
		font-size: 0.85rem;
		margin-bottom: 0.35rem;
	}
	.increments div {
		display: flex;
		padding: 3px;
		border: 1px solid var(--border);
		border-radius: 10px;
	}
	.increments button {
		flex: 1;
		border: 0;
		background: transparent;
		color: var(--muted);
		padding: 0.55rem 0.25rem;
		border-radius: 7px;
		font-size: 0.8rem;
		cursor: pointer;
	}
	.increments .chosen {
		background: var(--accent);
		color: white;
	}
	.adjust-buttons {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.65rem;
	}
	.fine-hint {
		margin: 0.4rem 0 0;
	}
	.step-actions {
		grid-column: 1 / -1;
	}
	@media (max-width: 700px) {
		.adjustment {
			grid-template-columns: minmax(0, 1fr);
		}
		.step-actions button {
			width: 100%;
		}
		.adjust-buttons .button {
			font-size: 0.8rem;
			padding: 0.75rem 0.5rem;
		}
	}
</style>
