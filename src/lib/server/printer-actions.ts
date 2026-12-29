import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import type { ActionRequest } from '#lib/domain/printer.js';
import { OperatorAccess } from './authority.js';
import { Controls } from './capabilities.js';
import { conflict } from './operation-result.js';

/** Forms and interactive commands enter the same process-owned queue. */
export const submitPrinterAction = (request: ActionRequest, accountId: string) =>
	Effect.gen(function* () {
		if (accountId !== (yield* OperatorAccess).actor.id)
			error(
				403,
				'The signed-in account changed. Reload this page before submitting another action.'
			);
		return yield* (yield* Controls).submit(request);
	}).pipe(conflict);
