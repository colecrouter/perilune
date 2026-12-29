import { getRequestEvent } from '$app/server';
import { error, json, type RequestEvent } from '@sveltejs/kit';
import { Context, Effect } from 'effect';
import { UploadAuthorization } from './authority.js';
import { JobService } from './job-service.js';
import { SlicerService } from './slicer-service.js';

/** Constructed for each slicer request, never retained. The token stays in the
 * closure and the print service checks it again at admission and dispatch. */
const slicerKey = Effect.gen(function* () {
	const token = getRequestEvent().request.headers.get('X-Api-Key');
	if (!token) error(401, 'Supply a Perilune slicer key.');
	const jobs = yield* JobService;
	const key = yield* jobs.authenticateKey(token).pipe(Effect.orDie);
	if (!key) error(401, 'Invalid or expired slicer key.');
	const service = yield* SlicerService;
	return {
		valid: Effect.sync(key.upload),
		start: key.print
			? (filename: string) =>
					service.start(token, filename).pipe(
						Effect.match({
							onFailure: ({ status, message }) =>
								json({ error: { code: status, message } }, { status }),
							onSuccess: (receipt) => receipt
						})
					)
			: undefined
	};
});
export class SlicerAccess extends Context.Service<
	SlicerAccess,
	Pick<Effect.Success<typeof slicerKey>, 'start'>
>()('perilune/SlicerAccess') {}

export const slicerAccess = slicerKey.pipe(
	Effect.map(({ valid, start }) =>
		Context.make(SlicerAccess, { start }).pipe(Context.add(UploadAuthorization, valid))
	)
);

/** Moonraker-compatible discovery also accepts a signed-in browser. */
export const discoveryRequest = (event: RequestEvent) => event.request.headers.has('X-Api-Key');
