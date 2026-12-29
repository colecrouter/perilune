<script lang="ts">
	import SettingSwitch from './SettingSwitch.svelte';
	import FeedbackRegion from './FeedbackRegion.svelte';
	import { canReviewPrinterLock } from '#lib/domain/printer-locks.js';
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import { preferencesContext } from '#lib/client/preferences.svelte.js';
	import { isHttpError } from '@sveltejs/kit';
	import type { ConsoleSnapshot, ConsoleReceipt } from '#lib/domain/console.js';
	import { groupConsoleLines, type ConsoleDisplayLine } from '#lib/domain/console-display.js';
	import { consoleScript } from '#lib/domain/console.js';
	let {
		snapshot,
		connected,
		onSubmit,
		onFind,
		onPin
	}: {
		snapshot: ConsoleSnapshot & { pins: string[] };
		connected: boolean;
		onSubmit: (request: { id: string; script: string }) => Promise<ConsoleReceipt>;
		onFind: (id: string) => Promise<ConsoleReceipt | null>;
		onPin: (request: { name: string; pinned: boolean }) => Promise<unknown>;
	} = $props();
	let draft = $state(''),
		search = $state(''),
		filter = $state('all'),
		showInternal = $state(false),
		compact = $state(true),
		follow = $state(true);
	const preferences = preferencesContext();
	let followedPreference: boolean | undefined;
	$effect(() => {
		if (!preferences) return;
		filter = preferences.values.consoleFilter;
		showInternal = preferences.values.consoleShowInternal;
		compact = preferences.values.consoleCompact;
		const next = preferences.values.consoleFollow;
		if (next !== followedPreference) {
			followedPreference = next;
			follow = next;
		}
	});
	let message = $state(''),
		pending = $state(false),
		pinPending = $state('');
	let request = $state<{ id: string; script: string } | null>(null),
		uncertain = $state<{ id: string; script: string } | null>(null);
	let composer = $state<HTMLTextAreaElement | null>(null);
	async function recallCommand(script: string) {
		draft = script;
		historyIndex = -1;
		historyDraft = script;
		await tick();
		composer?.focus();
		composer?.setSelectionRange(script.length, script.length);
		composer?.scrollIntoView({ block: 'nearest' });
	}
	let historyIndex = $state(-1),
		historyDraft = '',
		historyEntries: string[] = [];
	function historyKey(event: KeyboardEvent) {
		if (
			event.isComposing ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			!['ArrowUp', 'ArrowDown'].includes(event.key)
		)
			return;
		const input = event.currentTarget as HTMLTextAreaElement;
		if (input.selectionStart !== input.selectionEnd) return;
		const up = event.key === 'ArrowUp';
		if (
			up
				? input.value.slice(0, input.selectionStart).includes('\n')
				: input.value.slice(input.selectionEnd).includes('\n')
		)
			return;
		if (historyIndex === -1) {
			if (!up) return;
			historyEntries = [
				...new Set(
					[...snapshot.receipts].sort((a, b) => b.createdAt - a.createdAt).map((r) => r.script)
				)
			];
			if (!historyEntries.length) return;
			historyDraft = draft;
		}
		event.preventDefault();
		historyIndex = up ? Math.min(historyIndex + 1, historyEntries.length - 1) : historyIndex - 1;
		draft = historyIndex < 0 ? historyDraft : historyEntries[historyIndex]!;
	}
	let log = $state<HTMLDivElement | null>(null);
	const reason = $derived(snapshot.reason);
	const macros = $derived(
		snapshot.macros
			.filter(
				(m) =>
					(showInternal || !m.name.startsWith('_')) &&
					`${m.name} ${m.description}`.toLowerCase().includes(search.toLowerCase())
			)
			.sort(
				(a, b) =>
					Number(snapshot.pins.includes(b.name)) - Number(snapshot.pins.includes(a.name)) ||
					a.name.localeCompare(b.name)
			)
	);
	const lines = $derived<ConsoleDisplayLine[]>(
		[
			...snapshot.responses.map((r) => ({ ...r, detail: 'Printer response' })),
			...snapshot.receipts.map((r) => ({
				id: r.id,
				at: r.createdAt,
				kind: r.status === 'failed' || r.status === 'unknown' ? 'error' : 'command',
				text: r.script,
				detail: `${snapshot.mode === 'simulator' ? 'Simulator' : 'Printer'} · ${r.status}`,
				receipt: r
			}))
		].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
	);
	const groups = $derived(
		groupConsoleLines(lines, compact).filter(
			(group) =>
				filter === 'all' ||
				(filter === 'errors' ? group.latest.kind === 'error' : group.latest.kind === 'command')
		)
	);
	const activity = $derived(
		lines
			.map(
				(line) =>
					`${line.id}:${line.text}:${line.receipt?.status ?? ''}:${line.receipt?.output.join('\n') ?? ''}:${line.receipt?.message ?? ''}`
			)
			.join('\n')
	);
	let positionedLog: HTMLDivElement | null = null;
	let scrollingToLatest = false;
	let followFrame: number | null = null;
	$effect(() => {
		void activity;
		if (!follow || !log) return;
		const element = log;
		const animate =
			positionedLog === element && !matchMedia('(prefers-reduced-motion: reduce)').matches;
		const from = element.scrollTop;
		const started = performance.now();
		const advance = (now: number) => {
			followFrame = null;
			if (!follow || log !== element) return;
			positionedLog = element;
			const target = Math.max(0, element.scrollHeight - element.clientHeight);
			const progress = animate ? Math.min(1, (now - started) / 180) : 1;
			scrollingToLatest = progress < 1;
			element.scrollTop = from + (target - from) * (1 - (1 - progress) ** 3);
			if (progress < 1) followFrame = requestAnimationFrame(advance);
		};
		followFrame = requestAnimationFrame(advance);
		return () => {
			if (followFrame !== null) cancelAnimationFrame(followFrame);
			followFrame = null;
		};
	});
	function pauseFollowing() {
		follow = false;
		scrollingToLatest = false;
		if (followFrame !== null) cancelAnimationFrame(followFrame);
		followFrame = null;
	}

	function collapseGroup(event: MouseEvent) {
		const details = (event.currentTarget as HTMLElement).closest('details');
		if (!details || !log) return;
		const top =
			details.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop;
		details.open = false;
		log.scrollTop = Math.max(0, top - 12);
	}

	$effect(() => {
		if (!uncertain) return;
		const found = snapshot.receipts.find((receipt) => receipt.id === uncertain!.id);
		if (found) {
			accepted(found);
			uncertain = null;
			message = 'Submission found in shared history. It was not sent again.';
		}
	});
	function accepted(receipt: ConsoleReceipt) {
		if (draft.trim() === receipt.script) {
			draft = '';
			historyIndex = -1;
		}
	}
	async function submit(script = draft) {
		message = '';
		if (!connected || reason || pending || uncertain) return;
		try {
			request = { id: crypto.randomUUID(), script: consoleScript(script) };
			await send();
		} catch (cause) {
			message = cause instanceof Error ? cause.message : 'Check the command.';
		}
	}
	async function send() {
		if (!request || !connected || reason || pending || uncertain) return;
		const current = request;
		pending = true;
		message = '';
		try {
			const receipt = await onSubmit(current);
			accepted(receipt);
			request = null;
		} catch (cause) {
			if (isHttpError(cause)) {
				message =
					typeof cause.body?.message === 'string'
						? cause.body.message
						: 'Command rejected. Your input is kept.';
			} else {
				uncertain = current;
				message =
					'Submission outcome is uncertain. Check its receipt before sending another command. Nothing will be resent automatically.';
			}
		} finally {
			pending = false;
		}
	}
	async function check() {
		if (!uncertain || pending) return;
		pending = true;
		try {
			const receipt = await onFind(uncertain.id);
			if (receipt) {
				accepted(receipt);
				uncertain = null;
				message = 'Submission found. Check its status in history.';
			} else
				message =
					'No receipt found yet. Keep this request ID and check again; absence does not prove the original request cannot arrive.';
		} catch {
			message = 'Could not check the receipt. Your input and request ID are kept.';
		} finally {
			pending = false;
		}
	}
	function stopTracking() {
		if (!uncertain || pending) return;
		if (
			window.confirm(
				`Stop tracking request ${uncertain.id}? This does not cancel it; it may still appear in history. A new submission could run again.`
			)
		) {
			uncertain = null;
			message =
				'Stopped tracking the request. It was not cancelled or resent; check shared history before submitting it again.';
		}
	}
	async function pin(name: string) {
		if (pinPending) return;
		pinPending = name;
		try {
			await onPin({ name, pinned: !snapshot.pins.includes(name) });
		} catch {
			message = 'Could not update this shortcut.';
		} finally {
			pinPending = '';
		}
	}
</script>

<div class="console-grid">
	<section class="panel macros">
		<h2>Printer macros</h2>
		<label class="search">
			Find a macro<input type="search" bind:value={search} placeholder="Name or description" />
		</label>
		<label class="check">
			<SettingSwitch
				bind:checked={showInternal}
				onchange={(event) =>
					preferences?.update({ consoleShowInternal: event.currentTarget.checked })}
			/>Show internal macros
		</label>
		{#each macros as macro}<article>
				<div class="macro-title">
					<h3>{macro.name}</h3>
					<button
						class="pin"
						disabled={!!pinPending || !connected}
						aria-label={`${snapshot.pins.includes(macro.name) ? 'Unpin' : 'Pin'} ${macro.name}`}
						aria-pressed={snapshot.pins.includes(macro.name)}
						onclick={() => pin(macro.name)}
					>
						{snapshot.pins.includes(macro.name) ? '★' : '☆'}
					</button>
				</div>
				<p>{macro.description}</p>
				<button
					class="macro-run"
					aria-label={`Run ${macro.name}`}
					disabled={!connected || !!reason || pending || !!uncertain}
					onclick={() => {
						void submit(macro.name);
					}}
				>
					Run
				</button>
			</article>{:else}<p class="muted">
				{search
					? 'No matching macros.'
					: snapshot.mode === 'moonraker'
						? 'No macros discovered yet. They appear when Klipper is ready.'
						: 'No macros to show.'}
			</p>{/each}
		<a href="https://www.klipper3d.org/Command_Templates.html" target="_blank" rel="noreferrer">
			Understanding Klipper macros ↗
		</a>
	</section>
	<section class="panel console">
		<div class="console-heading">
			<div>
				<h2>Command log</h2>
				<p class="muted">
					{snapshot.mode === 'simulator'
						? 'Simulator diagnostics · no physical commands'
						: snapshot.executionEnabled
							? 'Live printer · commands run when submitted'
							: 'Live responses · execution disabled'}
				</p>
			</div>
			<span class="connection">
				{snapshot.connection === 'connected' ? 'Connected' : 'Printer unavailable'}
			</span>
		</div>
		<details class="log-options">
			<summary>History display</summary>
			<div class="log-tools">
				<label>
					Show<select
						bind:value={filter}
						onchange={(event) =>
							preferences?.update({
								consoleFilter: event.currentTarget.value as 'all' | 'errors' | 'commands'
							})}
					>
						<option value="all">All activity</option><option value="errors">
							Errors & unknown outcomes
						</option><option value="commands">Submitted commands</option>
					</select>
				</label><label class="check">
					<SettingSwitch
						bind:checked={follow}
						onchange={(event) => {
							if (!event.currentTarget.checked) pauseFollowing();
							preferences?.update({ consoleFollow: event.currentTarget.checked });
						}}
					/>Follow latest
				</label>
				<label class="check">
					<SettingSwitch
						bind:checked={compact}
						onchange={(event) =>
							preferences?.update({ consoleCompact: event.currentTarget.checked })}
					/>Group repeated responses
				</label>
			</div>
		</details>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (Readers can focus output and interrupt automatic scrolling with keyboard, touch or pointer.) -->
		<div
			class="log"
			bind:this={log}
			role="region"
			aria-label="Console history"
			tabindex="0"
			onwheel={pauseFollowing}
			ontouchstart={pauseFollowing}
			onpointerdown={pauseFollowing}
			onkeydown={(event) => {
				if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
					pauseFollowing();
			}}
			onscroll={() => {
				if (!log) return;
				const remaining = log.scrollHeight - log.scrollTop - log.clientHeight;
				if (remaining <= 1) scrollingToLatest = false;
				else if (!scrollingToLatest && remaining > 48) pauseFollowing();
			}}
		>
			{#each groups as group (group.id)}{@const line = group.latest}
				<div class:error={line.kind === 'error'} class="log-entry">
					<div class="meta">
						<time>{new Date(line.at).toLocaleTimeString()}</time><span>{line.detail}</span>
					</div>
					{#if group.lines.length > 1}<details
							class="response-group"
							ontoggle={(event) => {
								if (event.currentTarget.open) pauseFollowing();
							}}
						>
							<summary>
								<span>
									{group.temperature ? 'Temperature updates' : 'Repeated response'} · {group.lines
										.length} messages
								</span>
								<pre>{line.text}</pre>
							</summary>
							<button class="collapse-group" onclick={collapseGroup}>Collapse messages</button>
							<ol>
								{#each group.lines as original (original.id)}<li>
										<time>{new Date(original.at).toLocaleTimeString()}</time>
										<pre>{original.text}</pre>
									</li>{/each}
							</ol>
						</details>{:else if line.receipt}<button
							class="recall-command"
							aria-label={`Copy command to draft: ${line.text}`}
							title="Copy to command draft"
							onclick={() => void recallCommand(line.text)}
						>
							<pre>{line.text}</pre>
						</button>{:else}<pre>{line.text}</pre>{/if}
					{#if 'receipt' in line && line.receipt}<div class="output">
							{#each line.receipt.output as output}<pre>{output}</pre>{/each}{#if line.receipt.message}<p>
									{line.receipt.message}
								</p>{/if}{#if ['queued', 'sending'].includes(line.receipt.status)}<p role="status">
									{line.receipt.status === 'queued'
										? 'Waiting to run…'
										: 'Waiting for command completion…'}
								</p>{/if}
						</div>{/if}
				</div>{:else}<p class="empty">
					{filter === 'errors'
						? 'No errors in retained history.'
						: 'Responses and submitted commands will appear here.'}
				</p>{/each}
		</div>
		<label class="composer">
			Command<textarea
				bind:this={composer}
				bind:value={draft}
				onkeydown={historyKey}
				oninput={() => {
					historyIndex = -1;
				}}
				aria-describedby="console-history-hint"
				rows="3"
				maxlength="2048"
				placeholder={snapshot.mode === 'simulator'
					? 'Try HELP, M105, or PERILUNE_STATUS'
					: 'Enter G-code or a macro to send to the printer.'}
				spellcheck="false"></textarea>
		</label>

		{#if snapshot.mode === 'moonraker'}<p class="muted small">
				Commands and macros run on the real printer and may move or heat it.
			</p>{/if}
		<button
			class="button primary send-command"
			disabled={!connected || !!reason || pending || !!uncertain || !draft.trim()}
			onclick={() => void submit()}
		>
			Send command
		</button>
		<FeedbackRegion active={!!reason} roomy label="Console readiness">
			{#if reason}<p class="notice" role="status">
					{reason}
					{#if connected && snapshot.guidance && canReviewPrinterLock(snapshot.guidance, page.data.user?.role)}<a
							href={snapshot.guidance.href}
						>
							{snapshot.guidance.label} →
						</a>{/if}
				</p>{/if}
		</FeedbackRegion>
		<p id="console-history-hint" class="muted small keyboard-hint">
			Physical keyboard: ↑ / ↓ at the first / last line recalls recent commands and restores your
			draft.
		</p>
		{#if uncertain}<div class="notice">
				<p>Unconfirmed request: <code>{uncertain.id}</code></p>
				<button disabled={pending} onclick={check}>Check receipt</button><button
					disabled={pending}
					onclick={stopTracking}
				>
					Stop tracking…
				</button>
			</div>{/if}
		{#if message}<p role="status" class="notice">{message}</p>{/if}
	</section>
</div>

<style>
	.console-grid {
		display: grid;
		grid-template-columns: minmax(250px, 340px) minmax(0, 1fr);
		gap: 1.2rem;
		align-items: start;
	}
	.panel {
		padding: 1.4rem;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--surface);
		min-width: 0;
	}
	h2 {
		font-size: 1.7rem;
		margin: 0 0 0.5rem;
	}
	h3 {
		font-size: 0.95rem;
		overflow-wrap: anywhere;
		margin: 0;
	}
	p {
		line-height: 1.6;
	}
	article {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		column-gap: 0.5rem;
		padding: 0.65rem 0;
		border-top: 1px solid var(--border);
	}
	article p {
		font-size: 0.85rem;
		color: var(--muted);
		margin: 0.25rem 0 0;
		grid-column: 1 / -1;
	}
	.macro-run {
		grid-column: 2;
		grid-row: 1;
	}
	.macro-title {
		min-width: 0;
	}
	.macro-title h3 {
		font-size: 0.85rem;
	}
	.send-command {
		width: 100%;
		margin-top: 0.5rem;
	}
	.composer {
		margin-top: 0.8rem;
	}
	.keyboard-hint {
		margin: 0.4rem 0 0;
	}
	.macro-title,
	.console-heading,
	.log-tools {
		display: flex;
		justify-content: space-between;
		gap: 0.8rem;
		align-items: center;
	}
	.log-options {
		margin: 0.75rem 0;
		font-size: 0.85rem;
	}
	summary {
		cursor: pointer;
		color: var(--muted);
	}
	.console-heading {
		align-items: start;
	}
	.connection {
		font-size: 0.75rem;
		color: var(--muted);
		white-space: nowrap;
	}
	.muted {
		color: var(--muted);
	}
	.small {
		font-size: 0.78rem;
	}
	.search,
	.composer {
		display: grid;
		gap: 0.5rem;
		font-weight: 600;
	}
	.search {
		margin: 0.65rem 0 0.25rem;
	}
	.check {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		min-height: 44px;
		font-size: 0.85rem;
	}
	input[type='search'],
	textarea,
	select {
		background: var(--surface);
		color: var(--text);
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		font: inherit;
		padding: 0.6rem;
		min-height: 44px;
		max-width: 100%;
	}
	textarea {
		width: 100%;
		resize: vertical;
		font:
			0.9rem/1.6 ui-monospace,
			monospace;
	}
	button {
		min-height: 44px;
		padding: 0.5rem 0.8rem;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		background: var(--surface);
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.pin {
		font-size: 1.3rem;
		padding: 0.2rem 0.7rem;
		flex-shrink: 0;
	}
	.log-tools {
		flex-wrap: wrap;
		margin: 1rem 0;
	}
	.log-tools > label:first-child {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		font-size: 0.85rem;
	}
	.log {
		height: clamp(180px, 32vh, 360px);
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--canvas);
	}
	.recall-command {
		display: block;
		width: 100%;
		text-align: left;
		border: 0;
		background: transparent;
		padding: 0.25rem 0;
		border-radius: 0.25rem;
		color: var(--accent);
	}
	.recall-command:hover {
		text-decoration: underline;
	}
	.recall-command:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.log-entry {
		padding: 0.8rem 1rem;
		border-bottom: 1px solid var(--border);
	}
	.meta {
		display: flex;
		gap: 1rem;
		color: var(--muted);
		font-size: 0.7rem;
	}
	.log-entry.error {
		border-left: 3px solid #b97154;
	}
	.log pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font:
			0.83rem/1.6 ui-monospace,
			monospace;
		margin: 0.5rem 0;
	}
	.output {
		color: var(--muted);
		font-size: 0.85rem;
	}
	.empty {
		padding: 1rem;
		color: var(--muted);
	}
	.notice {
		background: var(--canvas);
		border-left: 3px solid var(--border-strong);
		padding: 0.8rem;
		font-size: 0.85rem;
		overflow-wrap: anywhere;
	}
	.collapse-group {
		position: sticky;
		top: 0;
		z-index: 1;
		margin: 0.5rem 0;
	}
	.response-group summary {
		cursor: pointer;
	}
	.response-group summary > span {
		font-size: 0.75rem;
		color: var(--muted);
	}
	.response-group ol {
		padding-left: 1.25rem;
	}
	.response-group li {
		margin-top: 0.75rem;
	}
	.response-group li time {
		color: var(--muted);
		font-size: 0.7rem;
	}
	a {
		color: var(--accent);
		font-size: 0.85rem;
	}
	@media (max-width: 850px) {
		.console-grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.console {
			grid-row: 1;
		}
		.panel {
			padding: 1rem;
		}
		.log-tools > label:first-child {
			flex-wrap: wrap;
		}
		.console-heading {
			flex-wrap: wrap;
		}
	}
</style>
