import { buildInfo } from '#lib/server/build-info.js';
import { json } from '@sveltejs/kit';
import { health } from '#lib/server/scopes.js';

export async function GET() {
	return json(
		{ status: await health(), ...buildInfo },
		{ headers: { 'Cache-Control': 'no-store' } }
	);
}
