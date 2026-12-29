import { Operator } from '#lib/server/scopes.js';
import { Effect } from 'effect';

export const load = Operator.handler(() => Effect.succeed({}));
