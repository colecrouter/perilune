import { error, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Authenticated } from '#lib/server/scopes.js';
import { Session } from '#lib/server/authority.js';
import { PersonalSettings } from '#lib/server/capabilities.js';

export const GET = Authenticated.handler(function* (event: RequestEvent) {
	const session = yield* Session;

	const image = event.url.searchParams.get('image');
	if (!image) error(404, 'Choose a notification image.');
	const result = yield* (yield* PersonalSettings).image(image).pipe(Effect.orDie);
	session.check();
	if (!result) error(404, 'Snapshot expired or unavailable.');
	return new Response(new Uint8Array(result.bytes), {
		headers: {
			'Content-Type': result.mime,
			'Cache-Control': 'no-store',
			'Cross-Origin-Resource-Policy': 'same-origin'
		}
	});
});
