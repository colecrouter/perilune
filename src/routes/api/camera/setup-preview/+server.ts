import { error, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Session, sessionSignal } from '#lib/server/authority.js';
import { CameraSetupService } from '#lib/server/camera-setup-service.js';
import { Owner } from '#lib/server/scopes.js';

export const GET = Owner.handler((event: RequestEvent) =>
	Effect.gen(function* () {
		const session = yield* Session;
		const token = event.url.searchParams.get('token');
		if (!token || !/^[a-f0-9-]{36}$/.test(token) || event.url.searchParams.size !== 1)
			error(400, 'Choose a valid camera preview.');
		const service = yield* CameraSetupService;
		// The token is scoped to the owner session. Upstream receives no browser query.
		const request = new Request(new URL('/api/camera/snapshot', event.url), {
			signal: yield* sessionSignal
		});
		const response = yield* service
			.preview(session.identity.session.id, token, request)
			.pipe(Effect.orElseSucceed(() => new Response(null, { status: 404 })));
		if (!response.ok) {
			if (response.body) yield* Effect.promise(() => response.body!.cancel());
			return new Response('Snapshot preview unavailable.', {
				status: response.status,
				headers: { 'Cache-Control': 'no-store' }
			});
		}
		const bytes = yield* Effect.promise(() => response.arrayBuffer());
		session.check();
		return new Response(bytes, {
			headers: {
				'Content-Type': 'image/jpeg',
				'Cache-Control': 'no-store',
				'X-Content-Type-Options': 'nosniff',
				'Cross-Origin-Resource-Policy': 'same-origin'
			}
		});
	}).pipe(Effect.scoped)
);
