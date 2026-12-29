import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { Effect, Schema } from 'effect';
import { PublicAccess, Session } from '#lib/server/authority.js';
import { Public, Authenticated } from '#lib/server/scopes.js';

const attempts = new Map<string, { count: number; expires: number }>();
function limit(polling: boolean) {
	const now = Date.now();
	for (const [ip, value] of attempts) if (value.expires <= now) attempts.delete(ip);
	const ip = `${polling ? 'poll' : 'action'}:${getRequestEvent().getClientAddress()}`;
	const entry = attempts.get(ip) ?? { count: 0, expires: now + 60_000 };
	if (entry.count >= (polling ? 600 : 30) || (!attempts.has(ip) && attempts.size >= 1000))
		error(429, 'Too many pairing attempts. Wait before trying again.', {
			retryAfter: Math.max(1, Math.ceil((entry.expires - now) / 1000))
		});
	entry.count++;
	attempts.set(ip, entry);
}
function pairingError(cause: unknown): never {
	if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
	error(400, cause instanceof Error ? cause.message : 'Pairing failed.');
}

const text = Schema.String.check(Schema.isMaxLength(1024));
const request = Schema.Struct({
	operation: Schema.Literals(['start', 'cancel', 'poll']),
	name: Schema.optional(text),
	token: Schema.optional(text)
});
export const pairBrowser = command(
	Schema.toStandardSchemaV1(request),
	Public.handler(function* (body: typeof request.Type) {
		const event = getRequestEvent();
		const service = yield* PublicAccess;
		limit(body.operation === 'poll');
		// Better Auth writes cannot be cancelled midway. Drain them before closing SQLite.
		return yield* Effect.promise(async () => {
			try {
				if (body.operation === 'start') {
					if (body.name === undefined) error(400, 'Name this browser.');
					return service.startPairing(body.name);
				}
				if (body.token === undefined) error(400, 'Invalid pairing request.');
				if (body.operation === 'cancel') {
					service.cancelPairing(body.token);
					return { ok: true };
				}
				const cookie = await service.redeemPairing(body.token);
				if (cookie)
					event.cookies.set(cookie.name, cookie.value, {
						httpOnly: true,
						secure: cookie.attributes.secure,
						sameSite: 'lax',
						maxAge: cookie.attributes.maxAge,
						path: '/'
					});
				return { approved: Boolean(cookie) };
			} catch (cause) {
				pairingError(cause);
			}
		}).pipe(Effect.uninterruptible);
	})
);

const decision = Schema.Struct({
	operation: Schema.Literals(['inspect', 'approve']),
	code: text,
	approve: Schema.optional(Schema.Boolean),
	integrationId: Schema.optional(text)
});
export const reviewPairing = command(
	Schema.toStandardSchemaV1(decision),
	Authenticated.handler(function* (body: typeof decision.Type) {
		const session = yield* Session;
		limit(false);
		try {
			if (body.operation === 'inspect')
				return { request: session.pairingRequest(body.code) ?? null };
			if (body.approve === undefined) error(400, 'Invalid approval.');
			session.approvePairing(body.code, body.approve, body.integrationId);
			return { ok: true };
		} catch (cause) {
			pairingError(cause);
		}
	})
);
