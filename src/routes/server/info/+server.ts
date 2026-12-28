import { json, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Authenticated, Slicer } from '#lib/server/scopes.js';
import { discoveryRequest } from '#lib/server/slicer-http.js';

export async function GET(event: RequestEvent) {
	await (discoveryRequest(event) ? Slicer : Authenticated).for(event).runPromise(Effect.void);
	return json({
		result: {
			moonraker_version: 'Perilune upload gateway',
			klippy_connected: false,
			klippy_state: 'disconnected',
			components: ['file_manager'],
			failed_components: [],
			warnings: []
		}
	});
}
