import { command, query } from '$app/server';
import { Schema } from 'effect';
import { consoleUpdates, Operator } from '#lib/server/scopes.js';
import { ConsoleCommands } from '#lib/server/capabilities.js';
import { conflict } from '#lib/server/operation-result.js';

export const getConsole = query.live(consoleUpdates);
const submission = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	script: Schema.String.check(Schema.isMaxLength(2048))
});
export const runConsole = command(
	Schema.toStandardSchemaV1(submission),
	Operator.handler(function* ({ id, script }: typeof submission.Type) {
		return yield* (yield* ConsoleCommands).submit(id, script).pipe(conflict);
	})
);
export const findConsole = query(
	Schema.toStandardSchemaV1(Schema.String.check(Schema.isUUID())),
	Operator.handler(function* (id: string) {
		return yield* (yield* ConsoleCommands).find(id).pipe(conflict);
	})
);
const pin = Schema.Struct({
	name: Schema.String.check(Schema.isMaxLength(64)),
	pinned: Schema.Boolean
});
export const pinMacro = command(
	Schema.toStandardSchemaV1(pin),
	Operator.handler(function* ({ name, pinned }: typeof pin.Type) {
		yield* (yield* ConsoleCommands).pin(name, pinned).pipe(conflict);
		return { ok: true };
	})
);
