import { form, getRequestEvent } from '$app/server';
import { error, redirect } from '@sveltejs/kit';
import { Effect } from 'effect';
import { parseSafetyForm, parseSafetyReview, type SafetyRequest } from '#lib/domain/safety.js';
import { OwnerAccess } from '#lib/server/authority.js';
import { Controls } from '#lib/server/capabilities.js';
import { formReceipt } from '#lib/server/form-receipt.js';
import { conflict } from '#lib/server/operation-result.js';
import { SafetyService } from '#lib/server/safety-service.js';
import { Operator, Owner } from '#lib/server/scopes.js';

function safetyRequest(data: Record<string, string>): SafetyRequest {
	try {
		return parseSafetyForm(data);
	} catch {
		error(400, 'Check and confirm the safety action. Nothing was submitted.');
	}
}

/** Operators can always stop the printer. Everything else here needs an owner. */
export const emergencyStop = form(
	'unchecked',
	Operator.handler(function* (data: Record<string, string>) {
		const { id } = safetyRequest({ ...data, intent: 'emergency' });
		return formReceipt('/safety', yield* (yield* Controls).emergency(id).pipe(conflict));
	})
);

export const submitSafetyAction = form(
	'unchecked',
	Owner.handler(function* (data: Record<string, string>) {
		const request = safetyRequest(data);
		if (request.operation.type === 'emergency')
			error(400, 'Use the emergency stop control. Nothing was submitted.');
		const { actor } = yield* OwnerAccess;
		return formReceipt(
			'/safety',
			yield* (yield* SafetyService).submit(request, actor).pipe(conflict)
		);
	})
);

/** Neither review sends a printer command. Verification records the hazard review first. */
export const reviewSafety = form(
	'unchecked',
	Owner.handler(function* (data: Record<string, string>) {
		let review: ReturnType<typeof parseSafetyReview>;
		try {
			review = parseSafetyReview(data);
		} catch {
			error(400, 'Confirm the safety review.');
		}
		const { id, intent } = review;
		const { actor } = yield* OwnerAccess;
		const service = yield* SafetyService;
		yield* (
			intent === 'review'
				? service.review(id, actor)
				: service.acknowledge(id, actor).pipe(Effect.andThen(service.verify(id, actor)))
		).pipe(conflict);
		// Recovery stays on its page so the operator can see the controls unlock.
		if (intent === 'verify' && getRequestEvent().isRemoteRequest) return { verified: true };
		redirect(303, '/');
	})
);
