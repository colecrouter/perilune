import { expect, test } from 'vite-plus/test';
import { jobControlReason } from './current-job.js';
import { filamentChangeActive } from './filament-change.js';
import { motionReason } from './motion.js';
import { initialLiveSnapshot, initialSnapshot, type ActionRecord } from './printer.js';
import { printerLockNotices } from './printer-locks.js';
import { safetyReason, type SafetyAction } from './safety.js';
import { viewerSnapshot } from './viewer-snapshot.js';

const action = (status: ActionRecord['status']): ActionRecord => ({
	id: 'private-receipt',
	label: 'private-label',
	status,
	createdAt: 1,
	message: 'private-diagnostic'
});
const safety = (status: ActionRecord['status']): SafetyAction => ({
	...action(status),
	kind: 'cooldown',
	acknowledged: false,
	observed: false,
	reviewedAt: null
});

test('viewers receive telemetry and lock reasons without receipts, tokens or diagnostics', () => {
	const state = initialSnapshot();
	state.actions = [action('failed'), action('unknown')];
	state.failureNotices = [{ ...action('failed'), path: '/actions' }];
	state.safety = {
		enabled: true,
		halted: true,
		actions: [safety('unknown')],
		recovery: { token: 'private-token', reviewedAt: 1, restartId: 'private-restart' }
	};
	state.liveRecovery = {
		id: 'private-receipt',
		message: 'Printer needs review.',
		resumeFilename: 'private-resume'
	};
	state.filamentChange = {
		id: 'private-session',
		ownerId: 'private-owner',
		filename: state.job.filename,
		runId: state.job.runId!,
		generation: 1,
		settingsRevision: 2,
		fingerprint: 'private-fingerprint',
		step: 1,
		stage: 'review',
		startedAt: 1,
		expiresAt: 2,
		message: 'private-guidance',
		pendingMove: { kind: 'feed', startE: 1, distance: 5, operation: 'load' }
	};
	const before = structuredClone(state);
	const view = viewerSnapshot(state);
	expect(JSON.stringify(view)).not.toContain('private-');
	expect(view.filamentChange).not.toHaveProperty('pendingMove');
	expect(state).toEqual(before);
	expect(view.job).toEqual(state.job);
	expect(view.heaters).toEqual(state.heaters);
	expect(view.motion).toEqual(state.motion);
	expect(view.safety).toMatchObject({ enabled: true, halted: true });
	expect(safetyReason(view.safety)).toBe(safetyReason(state.safety));
	expect(jobControlReason(view)).toBe(jobControlReason(state));
	expect(view.liveRecovery?.message).toBe('Printer needs review.');
	expect(filamentChangeActive(view.filamentChange)).toBe(true);
	expect(printerLockNotices(view)).toEqual(printerLockNotices(state));
});

test.each(['queued', 'sending', 'unknown', 'failed', 'completed'] as const)(
	'a %s receipt locks a viewer’s display exactly as it locks an operator’s',
	(status) => {
		const state = initialSnapshot();
		state.job.state = 'standby';
		state.actions = [action(status)];
		expect(motionReason(viewerSnapshot(state), [])).toBe(motionReason(state, []));
		expect(jobControlReason(viewerSnapshot(state))).toBe(jobControlReason(state));
		state.actions = [];
		state.safety = { enabled: true, halted: false, actions: [safety(status)] };
		expect(safetyReason(viewerSnapshot(state).safety)).toBe(safetyReason(state.safety));
	}
);

test('an absent safety service stays absent', () => {
	const view = viewerSnapshot(initialLiveSnapshot());
	expect(view.safety).toBeUndefined();
	expect(view.actionPending).toBe(false);
});

test('workflow progress survives serialization without disclosing operator identities', () => {
	const state = initialLiveSnapshot();
	const session = {
		ownerId: 'private-account',
		ownerName: 'private-name',
		expiresAt: 100,
		message: null
	};
	state.calibration.session = {
		...session,
		id: 'offset',
		version: 1,
		stage: 'adjusting',
		startedAt: 1,
		baseline: 0,
		candidate: 0.1
	};
	state.meshProbe.session = {
		...session,
		id: 'mesh',
		stage: 'probing',
		startedAt: 1,
		completedSamples: 3,
		result: null
	};
	state.extrusion.session = {
		...session,
		id: 'feed',
		stage: 'extruding',
		completed: 5,
		distance: 10,
		rotationDistance: null,
		before: null,
		proposal: null
	};
	state.liveZ = {
		session: {
			...session,
			id: 'z',
			version: 1,
			stage: 'active',
			startedAt: 1,
			method: 'probe',
			z: 1,
			candidate: null
		}
	};
	const before = structuredClone(state);
	const view = viewerSnapshot(state);
	expect(JSON.stringify(view)).not.toContain('private-');
	expect(view.calibration.session?.candidate).toBe(0.1);
	expect(view.meshProbe.session?.completedSamples).toBe(3);
	expect(view.extrusion.session?.completed).toBe(5);
	expect(view.liveZ?.session?.stage).toBe('active');
	expect(printerLockNotices(view)).toEqual(printerLockNotices(state));
	expect(state).toEqual(before);
});
