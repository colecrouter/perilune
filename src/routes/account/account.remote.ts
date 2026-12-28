import { error } from '@sveltejs/kit';
import { Schema } from 'effect';
import { command, query } from '$app/server';
import { OwnerAccess, Session } from '#lib/server/authority.js';
import { Owner, Authenticated } from '#lib/server/scopes.js';

export const getAccess = query(
	Authenticated.handler(function* () {
		return (yield* Session).access();
	})
);

const id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const textId = Schema.toStandardSchemaV1(id);
function mutation<A>(run: () => A): A {
	try {
		return run();
	} catch (cause) {
		if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
		error(400, cause instanceof Error ? cause.message : 'Account action failed.');
	}
}
const invitation = Schema.Struct({
	role: Schema.Literals(['owner', 'operator', 'viewer']),
	email: Schema.optional(Schema.String.check(Schema.isMaxLength(254)))
});
export const inviteAccount = command(
	Schema.toStandardSchemaV1(invitation),
	Owner.handler(function* ({ role, email }: typeof invitation.Type) {
		const owner = yield* OwnerAccess;
		return mutation(() => ({ url: owner.invite(role, email) }));
	})
);
export const revokeAccount = command(
	textId,
	Owner.handler(function* (target: string) {
		const owner = yield* OwnerAccess;
		mutation(() => owner.revokeAccount(target));
	})
);
export const revokeInvitation = command(
	textId,
	Owner.handler(function* (hash: string) {
		const owner = yield* OwnerAccess;
		mutation(() => owner.revokeInvite(hash));
	})
);
export const requestRecoveryVerification = command(
	Authenticated.handler(function* () {
		mutation((yield* Session).requestVerification);
		return {
			message: 'Verification email queued. Open the link and confirm the address within 30 minutes.'
		};
	})
);
export const sendTestEmail = command(
	Owner.handler(function* () {
		mutation((yield* OwnerAccess).testMail);
		return {
			message:
				'Test email queued. Acceptance status appears below; inbox delivery depends on your mail server.'
		};
	})
);
const reset = Schema.Struct({ target: id, confirmed: Schema.Literal(true) });
export const createOwnerReset = command(
	Schema.toStandardSchemaV1(reset),
	Owner.handler(function* ({ target, confirmed }: typeof reset.Type) {
		const owner = yield* OwnerAccess;
		return mutation(() => owner.createReset(target, confirmed));
	})
);
export const revokeOwnerReset = command(
	textId,
	Owner.handler(function* (target: string) {
		const owner = yield* OwnerAccess;
		mutation(() => owner.revokeReset(target));
	})
);
