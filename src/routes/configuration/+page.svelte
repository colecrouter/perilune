<script lang="ts">
	import {
		getConfigurationDocument,
		saveConfiguration,
		applyConfiguration,
		readConfiguration
	} from './configuration.remote.js';
	import { calibrationHandoff } from '#lib/client/calibration-draft.svelte.js';
	import { untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import AppShell from '#lib/components/AppShell.svelte';
	import PendingConfiguration from '#lib/components/PendingConfiguration.svelte';
	import ConfigurationRecovery from '#lib/components/ConfigurationRecovery.svelte';
	import ConfigurationEditor from '#lib/components/ConfigurationEditor.svelte';
	import type { ConfigApplication } from '#lib/domain/config-application.js';
	import type { ConfigSources } from '#lib/domain/config-sources.js';
	import type { ConfigDocument, ConfigSave, ConfigSaved } from '#lib/domain/configuration.js';
	let { data } = $props();
	let dirty = $state(false);
	let applicationEnabled = $state(false);
	let application = $state<ConfigApplication | null>(null);
	let recovery = $state<ReturnType<typeof ConfigurationRecovery>>();
	let editor = $state<ReturnType<typeof ConfigurationEditor>>();
	let retained = $state(untrack(() => data.document));
	let retainedFiles = $state(untrack(() => data.files));
	$effect(() => {
		if (data.document) {
			retained = data.document;
			retainedFiles = data.files;
		}
	});
	beforeNavigate((navigation) => {
		if (
			dirty &&
			!navigation.willUnload &&
			navigation.to?.url.pathname !== '/configuration' &&
			!window.confirm(
				'Leave configuration with unsaved drafts? Export or save them first to keep your changes.'
			)
		)
			navigation.cancel();
	});
	const read = async (path: string) => {
		const document = getConfigurationDocument(path);
		await document.refresh();
		return document;
	};
	const resolveSources = async () => {
		const sources = readConfiguration({ sources: '@main' });
		await sources.refresh();
		return (await sources) as ConfigSources;
	};
	const save = (request: ConfigSave) => saveConfiguration({ ...request });
	const apply = async (
		request: ConfigSave & { sources?: { root: string; fingerprint: string } }
	) => {
		const result = await applyConfiguration({
			...request,
			action: 'apply',
			confirmedRestart: true
		});
		recovery?.showApplication(result);
	};
	const backup = async (path: string, id: string) =>
		((await readConfiguration({ file: path, backup: id })) as { text: string }).text;
</script>

<svelte:head><title>Configuration · Perilune</title></svelte:head>
<AppShell active="Configuration"
	><div class="config-page page-frame page-frame--wide serif">
		<header>
			<h1>Configuration</h1>
		</header>
		<ConfigurationRecovery
			bind:this={recovery}
			onEnabled={(value) => (applicationEnabled = value)}
			onRecovery={(value) => (application = value?.application ?? null)}
			onVerified={(record) => void editor?.reconcileSavedFile(record)}
		/>
		{#if applicationEnabled}
			<details class="staged">
				<summary>Staged calibration settings</summary>
				<PendingConfiguration />
			</details>
		{/if}
		<div id="configuration-editor" tabindex="-1">
			{#if data.issue}<section class="panel">
					<h2>Could not open that file</h2>
					<p role="alert">
						{data.issue}
						{retained ? 'Your open file and drafts have been kept.' : ''}
					</p>
					<a href="/configuration">Return to configuration files →</a>
				</section>{/if}
			{#if retained}<ConfigurationEditor
					bind:this={editor}
					document={retained}
					files={retainedFiles}
					onRead={read}
					onSave={save}
					{application}
					{applicationEnabled}
					onApply={apply}
					onResolveSources={resolveSources}
					onBackup={backup}
					calibrationProposal={calibrationHandoff.proposal?.ownerId === data.user?.id
						? calibrationHandoff.proposal
						: null}
					onDismissProposal={() => (calibrationHandoff.proposal = null)}
					onDirty={(value) => (dirty = value)}
				/>
			{:else if !data.issue}<section class="panel">
					<h2>No supported configuration files</h2>
					<p>
						Text files up to 256 KiB with cfg, conf, ini, yaml, yml, or json extensions appear here
						when available.
					</p>
				</section>{/if}
		</div>
	</div></AppShell
>

<style>
	.config-page {
		overflow-wrap: anywhere;
	}
	/* Opening staged settings after a restart must not scroll the focused result offscreen. */
	:global(#configuration-recovery:focus-within) ~ #configuration-editor {
		overflow-anchor: none;
	}
	header {
		margin-bottom: 1rem;
	}
	.staged {
		margin-bottom: 1rem;
	}
	summary {
		min-height: 44px;
		align-content: center;
		font-size: 0.9rem;
		font-weight: 550;
		cursor: pointer;
		color: var(--accent);
	}
	.panel {
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--surface);
	}
</style>
