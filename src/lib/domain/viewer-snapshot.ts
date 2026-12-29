import { actionPending } from './pending-action.js';
import type { PrinterSnapshot } from './printer.js';
import { safetyReason } from './safety.js';

// Keep the shared session shape until viewer observations have a separate type.
function anonymousSession<T extends { ownerId: string; ownerName: string }>(session: T | null) {
	return session && { ...session, ownerId: '', ownerName: 'Another operator' };
}

/**
 * Viewers observe the printer, not who operated it or why an action failed. Keep
 * telemetry, shared workflow progress and the reason controls are locked. Receipts,
 * recovery tokens and filament macro guidance stay on the server.
 */
export function viewerSnapshot(state: PrinterSnapshot): PrinterSnapshot {
	const { safety, liveRecovery, filamentChange } = state;
	return {
		...state,
		calibration: { ...state.calibration, session: anonymousSession(state.calibration.session) },
		meshProbe: { ...state.meshProbe, session: anonymousSession(state.meshProbe.session) },
		extrusion: { ...state.extrusion, session: anonymousSession(state.extrusion.session) },
		liveZ: state.liveZ && { ...state.liveZ, session: anonymousSession(state.liveZ.session) },
		actions: [],
		failureNotices: [],
		actionPending: actionPending(state),
		safety: safety && {
			enabled: safety.enabled,
			halted: safety.halted,
			actions: [],
			lock: safetyReason(safety)
		},
		liveRecovery: liveRecovery && { id: '', message: liveRecovery.message },
		filamentChange: filamentChange && {
			id: '',
			ownerId: '',
			filename: filamentChange.filename,
			runId: filamentChange.runId,
			generation: filamentChange.generation,
			settingsRevision: 0,
			fingerprint: '',
			step: filamentChange.step,
			stage: filamentChange.stage,
			startedAt: filamentChange.startedAt,
			expiresAt: filamentChange.expiresAt,
			message: ''
		}
	};
}
