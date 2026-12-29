import { command } from '$app/server';
import { Schema } from 'effect';
import { ManageJobs } from '#lib/server/capabilities.js';
import { jobOperation } from '#lib/server/job-operation.js';
import { Operator } from '#lib/server/scopes.js';

export const removeJob = command(
	Schema.toStandardSchemaV1(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
	Operator.handler(function* (id: string) {
		yield* jobOperation((yield* ManageJobs).remove(id));
	})
);
