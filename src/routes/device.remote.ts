import { remoteRecord } from '#lib/server/remote-input.js';
import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { Session } from '#lib/server/authority.js';
import { Authenticated } from '#lib/server/scopes.js';
import { PersonalSettings } from '#lib/server/capabilities.js';
import { preferencePatch } from '#lib/domain/preferences.js';

const record = remoteRecord(8192);
export const getNotificationKey = query(
	Authenticated.handler(function* () {
		return { publicKey: (yield* PersonalSettings).publicKey };
	})
);
export const manageNotifications = command(
	record,
	Authenticated.handler(function* (body: Record<string, unknown>) {
		const result = yield* (yield* PersonalSettings).manage(body).pipe(Effect.result);
		if (result._tag === 'Failure')
			error(
				400,
				'Could not update notifications. Re-enable notifications or check your preferences and try again. Test messages are limited to one every 30 seconds.'
			);
		return result.success;
	})
);
export const savePreferences = command(
	record,
	Authenticated.handler(function* (input: Record<string, unknown>) {
		const session = yield* Session;
		let patch;
		try {
			patch = preferencePatch(input);
		} catch {
			error(400, 'Choose valid display preferences.');
		}
		const service = yield* PersonalSettings;
		session.check();
		const preferences = yield* service.patch(patch).pipe(Effect.orDie);
		session.check();
		return { preferences };
	})
);

export const getPreferences = query(
	Authenticated.handler(function* () {
		const session = yield* Session;
		const preferences = yield* (yield* PersonalSettings).preferences.pipe(Effect.orDie);
		session.check();
		return { preferences };
	})
);
