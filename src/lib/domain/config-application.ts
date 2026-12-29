export type ApplicationPhase =
	| 'queued'
	| 'writing'
	| 'restarting'
	| 'ready'
	| 'error'
	| 'unknown'
	| 'reviewed';
export interface ExternalFileReview {
	id: string;
	expectedVersion: string;
	confirmedReview: true;
}
export interface ConfigApplication {
	id: string;
	path: string;
	mode: 'apply' | 'revert' | 'calibration' | 'discard';
	phase: ApplicationPhase;
	message: string;
	diagnostic: string | null;
	outcomeReason?:
		| 'external-edit'
		| 'pending-settings'
		| 'previous-file'
		| 'submitted-file'
		| 'not-dispatched';
	externalReview?: { version: string; owner: string };
	createdAt: number;
	updatedAt: number;
	writeVerified: boolean;
	revertOf: string | null;
	calibrationRun?: string;
}
// The owner must check the saved bytes before being offered a manual resolution.
// A reported startup error still needs repair, even when those bytes are familiar.
export function mayReviewRepair(record: ConfigApplication) {
	return (
		!record.diagnostic &&
		((record.phase === 'unknown' && record.outcomeReason === 'external-edit') ||
			(record.phase === 'error' &&
				(record.outcomeReason === 'previous-file' || record.outcomeReason === 'submitted-file')))
	);
}

// Recognizing a snapshot cannot verify a restart. Keep the same hold across
// polls, page loads and process restarts until an owner finishes recovery.
export function holdsConfiguration(record: ConfigApplication) {
	return (
		['queued', 'writing', 'restarting', 'unknown'].includes(record.phase) ||
		(record.phase === 'error' && (!!record.diagnostic || mayReviewRepair(record)))
	);
}
export interface ConfigRecovery {
	enabled: boolean;
	discardEnabled?: boolean;
	application: ConfigApplication | null;
}
export interface ApplyConfiguration {
	id: string;
	path: string;
	expectedVersion: string;
	text: string;
	sources?: { root: string; fingerprint: string };
	confirmedRestart: true;
}

export interface PendingConfigurationReview {
	path: string;
	manifest: Record<string, Record<string, string>>;
	fingerprint: string;
	sources: { root: string; fingerprint: string };
}
export interface SavePendingConfiguration {
	discard?: true;
	id: string;
	pending: string;
	sources: { root: string; fingerprint: string };
	confirmedRestart: true;
}
