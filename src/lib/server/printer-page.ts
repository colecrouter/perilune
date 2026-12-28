import { Effect } from 'effect';
import { Observation } from './capabilities.js';

/**
 * Pages that act on a recovery token or run identity read printer state on every
 * navigation. The root layout does not reload, and the live query starts later.
 */
export const currentPrinter = Effect.gen(function* () {
	return { snapshot: yield* (yield* Observation).personalized };
});
