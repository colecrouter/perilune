import { actionPending } from './pending-action.js';
import type { PrinterSnapshot } from './printer.js';
import { safetyReason } from './safety.js';

/**
 * Viewers observe the printer, not who operated it or why an action failed. Keep
 * telemetry, shared workflow progress and the reason controls are locked. Receipts,
 * recovery tokens and filament macro guidance stay on the server.
 */
export function viewerSnapshot(state: PrinterSnapshot): PrinterSnapshot {
	const { safety, liveRecovery, filamentChange } = state;
	return {
		...state,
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
