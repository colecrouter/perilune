import { error, type RequestEvent } from '@sveltejs/kit';
import { Catalog } from '#lib/server/capabilities.js';
import { jobOperation } from '#lib/server/job-operation.js';
import { jobUpload } from '#lib/server/job-http.js';
import { Authenticated } from '#lib/server/scopes.js';

export const GET = Authenticated.handler(function* (event: RequestEvent) {
	if (event.params.operation !== 'thumbnail') error(404, 'Unknown job operation.');
	const id = event.url.searchParams.get('id') ?? '';
	const bytes = yield* jobOperation((yield* Catalog).thumbnail(id));
	return new Response(bytes as BodyInit, {
		headers: {
			'Content-Type': 'image/png',
			'X-Content-Type-Options': 'nosniff',
			'Cache-Control': 'no-store'
		}
	});
});
export async function POST(event: RequestEvent) {
	if (event.params.operation === 'upload') return jobUpload(event);
	error(404, 'Unknown job operation.');
}
