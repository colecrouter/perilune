import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { OwnerAccess } from './authority.js';
import { ConfigurationService } from './config-service.js';
import { conflict } from './operation-result.js';

export const read = (input: Record<string, string>) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		const files = yield* ConfigurationService;
		if (input.sources) return yield* files.sources(input.sources, actor);
		if (!input.file) return yield* files.list(actor);
		if (input.backup) return { text: yield* files.backup(input.file, input.backup, actor) };
		return yield* files.read(input.file, actor);
	}).pipe(conflict);

export const document = (path: string) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		return yield* (yield* ConfigurationService).read(path, actor);
	}).pipe(conflict);

export const write = (body: Record<string, unknown>) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		const { id, path, expectedVersion, text } = body;
		if (
			typeof id !== 'string' ||
			typeof path !== 'string' ||
			typeof expectedVersion !== 'string' ||
			typeof text !== 'string'
		)
			error(400, 'Supply a file, base revision, text, and unique save ID.');
		return yield* (yield* ConfigurationService).save({ id, path, expectedVersion, text }, actor);
	}).pipe(conflict);
