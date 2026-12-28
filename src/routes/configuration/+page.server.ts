import { Effect } from 'effect';
import { ConfigurationService } from '#lib/server/config-service.js';
import { OwnerAccess } from '#lib/server/authority.js';
import { Owner } from '#lib/server/scopes.js';
import type { PageServerLoadEvent } from './$types.js';

export const load = Owner.handler(function* ({ url }: PageServerLoadEvent) {
	const { actor } = yield* OwnerAccess;
	const service = yield* ConfigurationService;
	const result = yield* Effect.gen(function* () {
		const files = yield* service.list(actor);
		const path =
			url.searchParams.get('file') ??
			(files.some((f) => f.path === 'printer.cfg') ? 'printer.cfg' : files[0]?.path);
		const document = path ? yield* service.read(path, actor) : null;
		return { files, document };
	}).pipe(Effect.result);
	return result._tag === 'Failure'
		? { files: [], document: null, issue: result.failure.message }
		: { ...result.success, issue: null };
});
