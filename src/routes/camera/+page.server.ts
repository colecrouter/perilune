import { Owner } from '#lib/server/scopes.js';
import { Effect } from 'effect';

export const load = Owner.handler(() => Effect.succeed({}));
