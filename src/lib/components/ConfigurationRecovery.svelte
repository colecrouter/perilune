<script lang="ts">
	import {
		acceptExternalConfiguration,
		getConfigurationDocument,
		getConfigurationRecovery,
		applyConfiguration,
		getConfigurationSnapshot
	} from '../../routes/configuration/configuration.remote.js';
	import { onMount } from 'svelte';
	import { snapshotExport } from '#lib/client/configuration-snapshot.js';
	import {
		holdsConfiguration,
		type ConfigApplication,
		type ConfigRecovery
	} from '#lib/domain/config-application.js';
	import ConfigurationRecoveryPanel from './ConfigurationRecoveryPanel.svelte';

	let {
		compact = false,
		onEnabled,
		onDiscardEnabled,
		onRecovery,
		onVerified,
		onRestoreSubmitted,
		applicationId
	}: {
		compact?: boolean;
		onEnabled?: (value: boolean) => void;
		onDiscardEnabled?: (value: boolean) => void;
		onRecovery?: (value: ConfigRecovery | null) => void;
		onVerified?: (record: ConfigApplication) => void;
		onRestoreSubmitted?: (id: string) => void;
		applicationId?: string | null;
	} = $props();

	const unavailable = 'Keep your draft. Wait for a connection before sending another request.';
	let recovery = $state<ConfigRecovery | null>(null);
	let networkFailure = $state('');
	let active = false;
	let refreshing: { generation: number; promise: Promise<void> } | undefined;
	let mutating = $state(false);
	let generation = 0;

	const application = $derived(
		applicationId === undefined || recovery?.application?.id === applicationId
			? recovery?.application
			: null
	);
	const available = $derived(
		!mutating &&
			!networkFailure &&
			(!recovery?.application || !holdsConfiguration(recovery.application))
	);

	await (async () => {
		try {
			recovery = await getConfigurationRecovery();
		} catch {
			networkFailure = unavailable;
		}
	})();

	$effect(() => {
		onRecovery?.(recovery);
		onEnabled?.(Boolean(available && recovery?.enabled));
		onDiscardEnabled?.(Boolean(available && (recovery?.discardEnabled ?? recovery?.enabled)));
	});

	async function download(side: 'before' | 'after') {
		if (!application) return;
		const { filename } = snapshotExport(application, side);
		const text = await getConfigurationSnapshot({ snapshot: application.id, side });
		if (!active) return;
		const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = filename;
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	function update(result: ConfigRecovery) {
		const previous = recovery?.application;
		const current = result.application;
		recovery = result;
		networkFailure = '';
		// A rejected file can still be on disk. Keep editor state in sync with confirmed writes.
		if (
			current &&
			(current.phase === 'reviewed' ||
				(current.writeVerified && (current.phase === 'ready' || current.phase === 'error'))) &&
			(previous?.id !== current.id ||
				previous.phase !== current.phase ||
				previous.writeVerified !== current.writeVerified)
		)
			onVerified?.(current);
	}

	async function refresh() {
		if (!active || mutating) return;
		const request = generation;
		if (refreshing?.generation === request) return refreshing.promise;
		const promise = readRecovery(request);
		refreshing = { generation: request, promise };
		try {
			await promise;
		} finally {
			if (refreshing?.promise === promise) refreshing = undefined;
		}
	}

	async function readRecovery(request: number) {
		try {
			const query = getConfigurationRecovery();
			await query.refresh();
			const result = await query;
			if (!active || request !== generation) return;
			update(result);
		} catch {
			if (active && request === generation) networkFailure = unavailable;
		}
	}

	onMount(() => {
		active = true;
		// A short outage may begin and end between status polls. Invalidate old
		// responses and require a fresh read before offering restart actions.
		const offline = () => {
			generation++;
			networkFailure = unavailable;
		};
		const online = () => void refresh();
		window.addEventListener('offline', offline);
		window.addEventListener('online', online);
		if (!navigator.onLine) offline();
		const timer = setInterval(() => void refresh(), 3000);
		return () => {
			window.removeEventListener('offline', offline);
			window.removeEventListener('online', online);
			active = false;
			clearInterval(timer);
		};
	});

	// Show a newly submitted operation immediately, even if a pre-submit poll finishes later.
	export function showApplication(record: ConfigApplication) {
		if (!active || !recovery) return;
		generation++;
		update({ ...recovery, application: record });
	}

	async function readCurrent(path: string) {
		const document = getConfigurationDocument(path);
		await document.refresh();
		return await document;
	}

	async function action(kind: 'check' | 'revert' | 'accept', expectedVersion = '') {
		if (!application || mutating || networkFailure) return;
		const id = kind === 'revert' ? crypto.randomUUID() : application.id;
		mutating = true;
		generation++;
		try {
			const record =
				kind === 'accept'
					? await acceptExternalConfiguration({ id, expectedVersion, confirmedReview: true })
					: await applyConfiguration(
							kind === 'check'
								? { action: kind, id }
								: {
										action: kind,
										id,
										revertOf: application.id,
										confirmedRestart: true
									}
						);
			if (active && kind === 'revert') onRestoreSubmitted?.(record.id);
			showApplication(record);
		} catch (cause) {
			// A lost response may still mean a restore was accepted. Read status before another attempt.
			mutating = false;
			await refresh();
			if (
				kind === 'accept' &&
				recovery?.application?.id === id &&
				recovery.application.phase === 'reviewed'
			)
				return;
			if (active && kind === 'revert' && recovery?.application?.id === id) {
				onRestoreSubmitted?.(id);
				return;
			}
			throw cause;
		} finally {
			mutating = false;
		}
	}
</script>

<ConfigurationRecoveryPanel
	{compact}
	embedded={applicationId !== undefined}
	recovery={recovery && application ? recovery : null}
	{networkFailure}
	onRefresh={refresh}
	onDownload={download}
	onCheck={() => action('check')}
	onReadCurrent={readCurrent}
	onAcceptExternal={(version) => action('accept', version)}
	onRestore={() => action('revert')}
/>
