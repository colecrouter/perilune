import { command } from '$app/server';
import { Schema } from 'effect';
import { Catalog, ManageJobs } from '#lib/server/capabilities.js';
import { jobOperation } from '#lib/server/job-operation.js';
import { Operator } from '#lib/server/scopes.js';

export const inspectRun = command(
	Schema.toStandardSchemaV1(
		Schema.Struct({
			id: Schema.String.check(Schema.isMaxLength(200)),
			filename: Schema.String.check(Schema.isMaxLength(500))
		})
	),
	Operator.handler(function* ({ id, filename }: { id: string; filename: string }) {
		const { refresh } = yield* ManageJobs;
		if (refresh) yield* jobOperation(refresh);
		const service = yield* Catalog;
		const catalog = yield* service.state;
		const run = catalog.runs.find((run) => run.id === id && run.filename === filename);
		if (!catalog.historyAvailable || !run?.fileId || run.ended === null)
			return {
				error:
					'The original file could not be verified. Select a file from the library to review it.'
			};
		if (!catalog.files.some((file) => file.id === run.fileId && file.name === filename))
			return {
				error: 'The original file was removed or replaced. Select another file from the library.'
			};
		return { file: yield* jobOperation(service.inspect(run.fileId)) };
	})
);
export const removeJob = command(
	Schema.toStandardSchemaV1(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
	Operator.handler(function* (id: string) {
		yield* jobOperation((yield* ManageJobs).remove(id));
	})
);
