// These exports exist only in the isolated Storybook build. Keep the application
// route and components intact. Printer writes and form submissions stay offline.
import { createAttachmentKey } from 'svelte/attachments';
import { error } from '@sveltejs/kit';
import { defaultPreferences, type PreferencePatch } from '#lib/domain/preferences.js';
import { dashboardScenario, type DashboardScenario } from '../stories/fixtures/dashboard.js';
import type { ConfigRecovery } from '#lib/domain/config-application.js';
import type { ConfigDocument } from '#lib/domain/configuration.js';
import { parseKlipperReference } from '#lib/domain/klipper-reference.js';
import {
	appliedSource,
	invalidSource,
	previousSource,
	repairedSource,
	recoveryScenario
} from '../stories/fixtures/klipper.js';
import source from '../src/lib/server/reference/source.json';

let scenario = dashboardScenario('idle');
let recovery: ConfigRecovery | null = null;
let snapshots = { before: previousSource, after: invalidSource };
export const page = {
	url: new URL('/', location.origin),
	data: {
		user: { id: 'storybook-owner', name: 'Avery', role: 'owner' as const },
		buildInfo: { version: 'Storybook', revision: 'fixture' },
		initial: scenario.initial,
		preferences: defaultPreferences,
		preferencesUnavailable: false
	}
};
export function showDashboard(state: DashboardScenario) {
	scenario = dashboardScenario(state);
	snapshots = { before: previousSource, after: invalidSource };
	page.url = new URL('/', location.origin);
	recovery =
		state === 'startupFailure' ? recoveryScenario('error') : { enabled: true, application: null };
	page.data.initial = scenario.initial;
	page.data.preferences = defaultPreferences;
}

export const resolve = (path: string) => path;
export const asset = (path: string) => `./${path}`;
const query = <T>(current: T) =>
	Object.assign(Promise.resolve(current), { current, connected: true, refresh: async () => {} });
export const getDashboard = () => query(scenario.initial);
export const getPrinter = () => query(scenario.initial.printer);
export const getTemperatureHistory = () => query(scenario.history);
export const beforeNavigate = () => {};

export type RecoveryScenario =
	| 'error'
	| 'restarting'
	| 'ready'
	| 'restored'
	| 'unknown'
	| 'external'
	| 'unavailable';
function restore(id = 'b400b801-475a-4028-aac8-b3b07b8a58a2') {
	// The new operation starts with exactly the file the previous one saved.
	snapshots = { before: snapshots.after, after: snapshots.before };
	const ready = recoveryScenario('ready');
	return {
		...ready,
		application: {
			...ready.application!,
			id,
			mode: 'revert' as const,
			revertOf: ready.application!.id,
			message: 'Previous file restored and fresh Klipper startup verified.'
		}
	};
}
export function showRecovery(state: RecoveryScenario) {
	showDashboard(state === 'error' ? 'startupFailure' : 'idle');
	page.url = new URL('/configuration', location.origin);
	if (state === 'ready') snapshots.after = appliedSource;
	if (state === 'external') {
		recovery = recoveryScenario('unknown');
		recovery.application!.outcomeReason = 'external-edit';
		return;
	}
	recovery =
		state === 'unavailable' ? null : state === 'restored' ? restore() : recoveryScenario(state);
}
export function getConfigurationRecovery() {
	if (!recovery) throw Error('Connection lost.');
	return query(recovery);
}
export function configurationDocument(): ConfigDocument {
	const text =
		recovery?.application?.outcomeReason === 'external-edit'
			? repairedSource
			: recovery?.application
				? snapshots.after
				: previousSource;
	return {
		path: 'printer.cfg',
		text,
		source: 'moonraker',
		version: text === previousSource ? 'v1' : 'v2',
		updatedAt: page.data.initial.printer.updatedAt,
		backups: []
	};
}
export const getConfigurationDocument = () => query(configurationDocument());
export const getConfigurationSnapshot = async ({ side }: { side: 'before' | 'after' }) =>
	snapshots[side];
export async function acceptExternalConfiguration(input: {
	id: string;
	expectedVersion: string;
	confirmedReview: true;
}) {
	if (
		input.confirmedReview &&
		input.id === recovery?.application?.id &&
		input.expectedVersion === configurationDocument().version &&
		recovery.application.outcomeReason === 'external-edit'
	) {
		recovery = recoveryScenario('reviewed');
		recovery.application!.outcomeReason = 'external-edit';
		return recovery.application!;
	}
	return offline();
}
export async function applyConfiguration(input: {
	id: string;
	action: string;
	confirmedRestart?: boolean;
}) {
	if (input.action === 'check') {
		if (recovery?.application?.phase === 'unknown' && !recovery.application.outcomeReason)
			recovery = recoveryScenario('error');
		return recovery?.application;
	}
	if (input.action === 'revert' && input.confirmedRestart) {
		recovery = restore(input.id);
		// The next real UI poll reads the final state. No timers or external requests.
		return { ...recovery.application, phase: 'restarting' };
	}
	return offline();
}
export async function getKlipperReference() {
	// Public bundled reference, loaded locally without the server fetcher.
	const { default: markdown } = await import('../src/lib/server/reference/Config_Reference.md?raw');
	return parseKlipperReference(markdown, source);
}
export const reviewPendingConfiguration = () => {
	throw Error('There are no pending calibration changes.');
};

export async function captureCamera() {
	const url = scenario.initial.camera.snapshotUrl;
	if (!url) return offline();
	return (await fetch(url)).arrayBuffer();
}

export async function savePreferences(patch: PreferencePatch) {
	page.data.preferences = { ...page.data.preferences, ...patch };
	return { preferences: page.data.preferences };
}

const message = 'Storybook preview. No command was sent.';
async function offline() {
	// An explicit rejection keeps the print journal clear between previews.
	error(409, message);
}
export {
	offline as saveConfiguration,
	offline as readConfiguration,
	offline as goto,
	offline as dismissFailureNotices,
	offline as reconcilePrinterAction,
	offline as resetSimulator,
	offline as setSimulatorConnection,
	offline as inspectRun,
	offline as submitAction
};

/** Render remote forms and reject every submission in the page. */
function form() {
	const field = (name: string) => ({ as: () => ({ name }) });
	let submit: ((form: { element: HTMLFormElement; submit: () => unknown }) => unknown) | undefined;
	const attributes = {
		method: 'POST' as const,
		action: '#',
		[createAttachmentKey()]: (element: HTMLFormElement) => {
			const preview = (event: SubmitEvent) => {
				event.preventDefault();
				void submit?.({ element, submit: () => ({ updates: offline }) });
			};
			element.addEventListener('submit', preview);
			return () => element.removeEventListener('submit', preview);
		}
	};
	// Like Kit, only the attributes above are enumerable when a form spreads this.
	return Object.defineProperties(attributes, {
		result: { value: undefined },
		fields: { value: new Proxy({}, { get: (_target, name) => field(String(name)) }) },
		for: { value: form },
		enhance: {
			value(callback: typeof submit) {
				submit = callback;
				return attributes;
			}
		}
	});
}
export const submitActionForm = form();
export const emergencyStop = form();
export const submitSafetyAction = form();
export const reviewSafety = form();
