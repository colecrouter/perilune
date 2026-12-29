import { Effect } from 'effect';
import { parseJobQuery, queryJobCatalog } from '#lib/domain/job-query.js';
import { defaultPreferences } from '#lib/domain/preferences.js';
import { Catalog, PersonalSettings } from '#lib/server/capabilities.js';
import { duringSession } from '#lib/server/job-operation.js';
import { Authenticated } from '#lib/server/scopes.js';
import type { LayoutServerLoadEvent } from './$types.js';

export const load = Authenticated.handler(
	Effect.fnUntraced(function* (event: LayoutServerLoadEvent) {
		event.depends('perilune:jobs');
		const service = yield* Catalog;
		const id = event.params.id;
		const before = (yield* service.state).files.find((file) => file.id === id);
		const inspectionError =
			before && !before.metadata
				? yield* service.inspect(before.id).pipe(
						Effect.match({
							onFailure: (cause) => cause.message,
							onSuccess: () => null
						})
					)
				: null;
		const preferences = yield* (yield* PersonalSettings).preferences.pipe(
			Effect.orElseSucceed(() => defaultPreferences)
		);
		const catalog = yield* service.state;
		const selected = catalog.files.find((file) => file.id === id) ?? null;
		const params = new URLSearchParams(event.url.searchParams);
		if (!params.has('size')) params.set('size', String(preferences.jobsPageSize));
		return {
			catalog: queryJobCatalog(catalog, parseJobQuery(params)),
			selected,
			missingFile: Boolean(id && !selected),
			inspectionError
		};
	}, duringSession)
);
