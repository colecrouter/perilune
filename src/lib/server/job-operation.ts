import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Session } from './authority.js';
import type { JobError } from './job-service.js';

// The Kit runner already interrupts the request on disconnect or shutdown. This
// second cancellation source covers logout, expiry and permission changes.
// raceFirst waits for the losing fiber's finalizers (including pending commits).
const revoked = (signal: AbortSignal): Effect.Effect<never> =>
	Effect.callback<void>((resume) => {
		const end = () => resume(Effect.void);
		if (signal.aborted) return end();
		signal.addEventListener('abort', end, { once: true });
		return Effect.sync(() => signal.removeEventListener('abort', end));
	}).pipe(Effect.map(() => error(401, 'Please sign in.')));

export const duringSession = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const session = yield* Session;
		return yield* Effect.acquireUseRelease(
			Effect.sync(session.watch),
			({ signal }) =>
				Effect.gen(function* () {
					if (signal.aborted) error(401, 'Please sign in.');
					const result = yield* Effect.raceFirst(operation, revoked(signal));
					session.check();
					return result;
				}),
			(lease) => Effect.sync(lease.release)
		);
	});

export const jobOperation = <A, R>(operation: Effect.Effect<A, JobError, R>) =>
	duringSession(operation).pipe(
		Effect.match({
			onFailure: (cause) => error(409, cause.message),
			onSuccess: (value) => value
		})
	);
