import { Schema } from 'effect';
import { formField, type FormFields } from './form-fields.js';
import type { ActionRecord } from './printer.js';
const identity = Schema.Struct({
	filename: Schema.String,
	runId: Schema.String.check(Schema.isUUID())
});
export const SafetyRequest = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	confirmed: Schema.Literal(true),
	operation: Schema.Union([
		Schema.Struct({
			type: Schema.Literal('stop'),
			recoveryOf: Schema.String.check(Schema.isUUID()),
			expectedJob: identity
		}),
		Schema.Struct({
			type: Schema.Literal('cooldown'),
			recoveryOf: Schema.String.check(Schema.isUUID())
		}),
		Schema.Struct({
			type: Schema.Literal('abortProbe'),
			recoveryOf: Schema.String.check(Schema.isUUID())
		}),
		Schema.Struct({ type: Schema.Literal('emergency') }),
		Schema.Struct({
			type: Schema.Literal('restart'),
			recoveryOf: Schema.String.check(Schema.isUUID())
		})
	])
});
export type SafetyRequest = typeof SafetyRequest.Type;
export interface SafetyAction extends ActionRecord {
	kind: SafetyRequest['operation']['type'];
	acknowledged: boolean;
	observed: boolean;
	reviewedAt: number | null;
}
export interface SafetySnapshot {
	enabled: boolean;
	halted: boolean;
	actions: SafetyAction[];
	recovery?: { token: string; reviewedAt: number | null; restartId: string | null };
	/** Why controls are locked, for viewers whose snapshot omits receipts and recovery tokens. */
	lock?: string | null;
}
export function safetyReason(safety?: SafetySnapshot): string | null {
	if (safety?.lock) return safety.lock;
	if (safety?.halted)
		return 'Emergency stop interlock is active. Complete the hazard review, then restart firmware and verify readiness before continuing.';
	if (safety?.actions.some((a) => ['queued', 'sending'].includes(a.status)))
		return 'A safety action is pending.';
	if (safety?.actions.some((a) => a.status === 'unknown' && a.reviewedAt === null))
		return 'Review the unknown safety action before continuing. It was not replayed.';
	return null;
}
export function parseSafetyForm(data: FormFields): SafetyRequest {
	const field = formField(data);
	const type = field('intent');
	const operation =
		type === 'stop'
			? {
					type,
					recoveryOf: field('recoveryOf'),
					expectedJob: { filename: field('filename'), runId: field('runId') }
				}
			: type === 'cooldown' || type === 'abortProbe' || type === 'restart'
				? { type, recoveryOf: field('recoveryOf') }
				: { type };
	if (field('confirmed') !== 'true') throw new Error('Confirm this safety action.');
	return Schema.decodeUnknownSync(SafetyRequest)({ id: field('id'), confirmed: true, operation });
}
const SafetyReview = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	intent: Schema.Literals(['review', 'verify']),
	confirmed: Schema.Literal('true')
});
export function parseSafetyReview(data: FormFields): typeof SafetyReview.Type {
	const field = formField(data);
	return Schema.decodeUnknownSync(SafetyReview)({
		id: field('actionId'),
		intent: field('intent'),
		confirmed: field('confirmed')
	});
}
