import { fail, redirect } from '@sveltejs/kit';
import { Effect } from 'effect';
import { parseSafetyForm } from '#lib/domain/safety.js';
import { boundedForm } from '#lib/server/action-body.js';
import { sameOrigin } from '#lib/server/auth/index.js';
import { Controls } from '#lib/server/capabilities.js';
import { currentPrinter } from '#lib/server/printer-page.js';
import { Operator } from '#lib/server/scopes.js';
import type { Actions } from './$types.js';

export const load = Operator.handler(() => currentPrinter);

/**
 * Compatibility for pages opened before remote forms. Their emergency stop still
 * posts here after an upgrade and must reach the printer. Current pages use
 * emergencyStop. Nothing else from an older page is accepted.
 */
export const actions: Actions = {
	default: async (event) => {
		sameOrigin(event.request);
		const body = await (await boundedForm(event.request)).text();
		const data = Object.fromEntries(new URLSearchParams(body));
		const result = await Operator.for(event).runPromise(
			Effect.gen(function* () {
				const { emergency } = yield* Controls;
				if (data.intent !== 'emergency')
					return fail(409, {
						message:
							'Perilune was updated. Nothing was submitted. Return to the overview and reload it before trying again.'
					});
				let id: string;
				try {
					({ id } = parseSafetyForm(data));
				} catch {
					return fail(400, {
						message: 'Check and confirm the safety action. Nothing was submitted.'
					});
				}
				// The older form unlocks for a refusal and treats any thrown error as unknown.
				return yield* emergency(id).pipe(
					Effect.match({
						onFailure: ({ message }) => fail(409, { message }),
						onSuccess: (receipt) => ({ receipt })
					})
				);
			})
		);
		if ('receipt' in result && event.request.headers.get('x-sveltekit-action') !== 'true')
			redirect(303, `/safety/${result.receipt.id}`);
		return result;
	}
};
