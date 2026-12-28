import { error, json, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { SlicerAccess } from '#lib/server/slicer-http.js';
import { Uploads } from '#lib/server/capabilities.js';
import { sameOrigin } from '#lib/server/auth/index.js';
import { Slicer } from '#lib/server/scopes.js';

const startPrint = Slicer.handler(function* (event: RequestEvent) {
	const { start } = yield* SlicerAccess;
	if (!start)
		return json(
			{
				error: {
					code: 403,
					message:
						'This key allows uploads only. Create an upload-and-print key in Perilune Jobs, or choose Upload only in your slicer.'
				}
			},
			{ status: 403 }
		);
	const bytes = yield* (yield* Uploads)
		.readBody(event.request, event.request.signal, 4096)
		.pipe(Effect.result);
	if (bytes._tag === 'Failure') error(400, 'Invalid print request.');
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(bytes.success));
	} catch {
		error(400, 'Invalid print request.');
	}
	if (
		!body ||
		typeof body !== 'object' ||
		!('filename' in body) ||
		typeof body.filename !== 'string'
	)
		error(400, 'Supply a G-code filename.');
	const receipt = yield* start(body.filename);
	if (receipt instanceof Response) return receipt;
	return json({ result: 'ok', perilune: { receiptId: receipt.id, status: receipt.status } });
});

export function POST(event: RequestEvent) {
	if (event.request.headers.has('Origin')) sameOrigin(event.request);
	return startPrint(event);
}
