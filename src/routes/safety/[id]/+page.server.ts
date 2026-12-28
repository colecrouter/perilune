import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Operator } from '#lib/server/scopes.js';
import { Controls } from '#lib/server/capabilities.js';
import type { PageServerLoadEvent } from './$types.js';

export const load = Operator.handler(function* ({ params }: PageServerLoadEvent) {
	if (!/^[a-f0-9-]{36}$/i.test(params.id)) error(404, 'Receipt not found.');
	const result = yield* (yield* Controls).safetyReceipt(params.id).pipe(Effect.result);
	if (result._tag === 'Failure') error(404, 'Receipt not found.');
	return { receipt: result.success };
});
