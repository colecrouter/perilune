import { Operator } from '#lib/server/scopes.js';
import { Effect } from 'effect';
import { Catalog, Controls, ManageJobs } from '#lib/server/capabilities.js';
import type { PageServerLoadEvent } from './$types.js';
import { duringSession } from '#lib/server/job-operation.js';

export const load = Operator.handler(
	Effect.fnUntraced(function* (event: PageServerLoadEvent) {
		const intent = event.url.searchParams.get('intent');
		if (intent === 'cancel')
			return {
				review: {
					intent,
					filename: (event.url.searchParams.get('filename') ?? '').slice(0, 1024),
					runId: (event.url.searchParams.get('runId') ?? '').slice(0, 128),
					fileId: '',
					name: ''
				}
			};
		if (intent === 'start') {
			const fileId = event.url.searchParams.get('fileId') ?? '';
			if (!/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/i.test(fileId)) return { review: null };
			const jobs = yield* Catalog;
			const controls = yield* Controls;
			const { refresh } = yield* ManageJobs;
			const file =
				fileId.length === 64
					? yield* Effect.gen(function* () {
							if (refresh) yield* refresh;
							return (yield* jobs.state).files.find((file) => file.id === fileId);
						}).pipe(Effect.orElseSucceed(() => undefined))
					: yield* controls.jobFile(fileId).pipe(Effect.orDie);
			if (file) {
				const inspected = yield* jobs.inspect(fileId).pipe(Effect.orElseSucceed(() => file));
				return {
					review: {
						intent,
						fileId,
						name: file.name,
						filename: '',
						runId: '',
						manualInterventions: inspected.metadata?.manualInterventions
					}
				};
			}
		}
		return { review: null };
	}, duringSession)
);
