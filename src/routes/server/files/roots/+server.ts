import { json, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Authenticated, Slicer } from '#lib/server/scopes.js';
import { discoveryRequest } from '#lib/server/slicer-http.js';

export async function GET(event: RequestEvent) {
	await (discoveryRequest(event) ? Slicer : Authenticated).for(event).runPromise(Effect.void);
	return json({
		result: [
			{
				name: 'gcodes',
				permissions:
					process.env.PERILUNE_MOONRAKER_URL?.trim() &&
					process.env.PERILUNE_LIVE_CONTROLS !== 'true'
						? 'r'
						: 'rw'
			}
		]
	});
}
