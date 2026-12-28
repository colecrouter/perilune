import { error } from '@sveltejs/kit';
import { Effect } from 'effect';

/** Only use for errors carrying an operator-safe message. Defects remain server errors. */
export const conflict = <A, E extends { message: string }, R>(operation: Effect.Effect<A, E, R>) =>
	operation.pipe(
		Effect.match({
			onFailure: (cause) => error(409, cause.message),
			onSuccess: (value) => value
		})
	);
