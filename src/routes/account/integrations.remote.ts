import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { Schema } from 'effect';
import { installationOrigin } from '#lib/server/auth/index.js';
import { Session, OperatorAccess } from '#lib/server/authority.js';
import { ManageJobs } from '#lib/server/capabilities.js';
import { jobOperation } from '#lib/server/job-operation.js';
import { Authenticated, Operator } from '#lib/server/scopes.js';
import type { KeySummary } from '#lib/server/job-service.js';

const idSchema = Schema.toStandardSchemaV1(
	Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
);

function* integrations(keys: KeySummary[]) {
	const session = yield* Session;
	session.check();
	return {
		host: installationOrigin,
		keys,
		browsers: session.browsers().map((browser) => ({
			id: String(browser.id),
			name: String(browser.name),
			created: Number(browser.created),
			integrationId: browser.integrationId === null ? null : String(browser.integrationId),
			lastUsed: Number(browser.lastUsed),
			expires: Number(browser.expires),
			current: browser.id === session.identity.session.id
		}))
	};
}
const pairedBrowsers = Authenticated.handler(() => integrations([]));
const pairedBrowsersAndKeys = Operator.handler(function* () {
	return yield* integrations(yield* jobOperation((yield* ManageJobs).keys));
});
export const getIntegrations = query(() =>
	getRequestEvent().locals.identity?.user.role === 'viewer'
		? pairedBrowsers()
		: pairedBrowsersAndKeys()
);

const newKey = Schema.Struct({
	name: Schema.String.check(Schema.isMaxLength(80)),
	canPrint: Schema.Boolean,
	expiresDays: Schema.optional(Schema.Literals([90, 365]))
});
export const createSlicerKey = command(
	Schema.toStandardSchemaV1(newKey),
	Operator.handler(function* (input: typeof newKey.Type) {
		return yield* jobOperation(
			(yield* ManageJobs).issueKey(input.name, input.canPrint, input.expiresDays)
		);
	})
);
export const revokeSlicerKey = command(
	idSchema,
	Operator.handler(function* (id: string) {
		yield* jobOperation((yield* ManageJobs).revokeKey(id));
	})
);
export const disconnectSlicer = command(
	idSchema,
	Operator.handler(function* (id: string) {
		const access = yield* OperatorAccess;
		try {
			access.disconnect(id);
		} catch (cause) {
			error(400, cause instanceof Error ? cause.message : 'Could not disconnect integration.');
		}
	})
);
export const revokePairedBrowser = command(
	idSchema,
	Authenticated.handler(function* (id: string) {
		const session = yield* Session;
		try {
			session.revokeBrowser(id);
		} catch (cause) {
			error(400, cause instanceof Error ? cause.message : 'Could not revoke browser.');
		}
	})
);
