import { buildInfo } from '#lib/server/build-info.js';
import { defaultPreferences } from '#lib/domain/preferences.js';
import { Observation, PersonalSettings } from '#lib/server/capabilities.js';
import type { LayoutServerLoad } from './$types.js';
import { Effect } from 'effect';
import { Authenticated } from '#lib/server/scopes.js';
import { Session } from '#lib/server/authority.js';

export const load: LayoutServerLoad = async (event) => {
	if (!event.locals.identity) return { user: null, buildInfo };
	return Authenticated.for(event).runPromise(
		Effect.gen(function* () {
			const session = yield* Session;
			const { user } = session.identity;
			const view = yield* Observation;
			const { preferences, ...initial } = yield* Effect.all({
				printer: view.personalized,
				camera: view.camera,
				preferences: (yield* PersonalSettings).preferences.pipe(
					Effect.catchCause(() => Effect.succeed(null))
				)
			});
			session.check();
			return {
				buildInfo,
				user: { id: user.id, name: user.name, role: user.role },
				initial,
				preferences: preferences ?? defaultPreferences,
				preferencesUnavailable: preferences === null
			};
		})
	);
};
