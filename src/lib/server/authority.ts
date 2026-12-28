import { Context, Effect } from 'effect';
import { error } from '@sveltejs/kit';
import type { JobError } from './job-service.js';
import type { ExecutionEvent } from 'sveltekit-effect/server';
import type { AuthService, Identity, Role } from './auth/service.js';

/** Authority is projected from the current session on every execution, never retained. */
export function identityFor(
	event: ExecutionEvent,
	auth: Pick<AuthService, 'valid'> | undefined,
	role: Role = 'viewer'
) {
	const identity = event.locals.identity;
	if (!identity || !auth?.valid(identity)) error(401, 'Please sign in.');
	if (role === 'owner' && identity.user.role !== 'owner')
		error(403, 'An owner account is required.');
	if (role === 'operator' && !['operator', 'owner'].includes(identity.user.role))
		error(403, 'An operator account is required.');
	return identity;
}

function session(auth: AuthService, identity: Identity) {
	const { user } = identity;
	const authorized = () => Boolean(auth.valid(identity));
	return {
		identity: {
			user: { id: user.id, name: user.name, role: user.role, authVersion: user.authVersion },
			session: { id: identity.session.id }
		},
		watch: () => auth.watch(identity),
		check: () => {
			if (!authorized()) error(401, 'Please sign in.');
		},
		access: () => ({
			recovery: auth.recoveryStatus(user.id),
			resetLinks: user.role === 'owner' ? auth.ownerResetStatus(identity) : null,
			accounts:
				user.role === 'owner'
					? auth.accounts().map(({ id, name, email, role }) => ({
							id: String(id),
							name: String(name),
							email: String(email),
							role: String(role)
						}))
					: [],
			invitations:
				user.role === 'owner'
					? auth.invitations().map(({ hash, role, expires, claimed, email, revoked }) => ({
							hash: String(hash),
							role: String(role),
							expires: Number(expires),
							claimed: claimed === null ? null : Number(claimed),
							email: email === null ? null : String(email),
							revoked: Number(revoked)
						}))
					: []
		}),
		browsers: () => auth.browsers(user.id),
		revokeBrowser: (id: string) => auth.revokeBrowser(user.id, id),
		requestVerification: () => auth.requestVerification(user.id),
		pairingRequest: (code: string) => auth.pairingRequest(code),
		approvePairing: (code: string, approve: boolean, integrationId?: string) =>
			auth.approvePairing(identity, code, approve, integrationId)
	};
}

function actor(auth: AuthService, identity: Identity) {
	const { id, name, role } = identity.user;
	// Workers keep this callback, not the request or a snapshot of the authorization decision.
	return { id, name, role, authorized: () => Boolean(auth.valid(identity)) };
}

function operator(auth: AuthService, identity: Identity) {
	return {
		actor: actor(auth, identity),
		disconnect: (id: string) => auth.disconnectIntegration(identity.user.id, id)
	};
}

function owner(auth: AuthService, identity: Identity) {
	const { id } = identity.user;
	return {
		actor: actor(auth, identity),
		invite: (role: Role, email?: string) => auth.invite(id, role, email),
		revokeAccount: (target: string) => auth.revokeAccount(id, target),
		revokeInvite: (hash: string) => auth.revokeInvite(id, hash),
		testMail: () => auth.testMail(id),
		createReset: (target: string, confirmed: boolean) =>
			auth.createOwnerReset(identity, target, confirmed),
		revokeReset: (target: string) => auth.revokeOwnerReset(identity, target)
	};
}

export class Session extends Context.Service<Session, ReturnType<typeof session>>()(
	'perilune/Session'
) {}
export class OperatorAccess extends Context.Service<OperatorAccess, ReturnType<typeof operator>>()(
	'perilune/OperatorAccess'
) {}
export class OwnerAccess extends Context.Service<OwnerAccess, ReturnType<typeof owner>>()(
	'perilune/OwnerAccess'
) {}
// Runs synchronously just before dispatch, including on the process worker.
// A key can still upload when it has never been granted print access.
export function slicerKeyCheck(auth: Pick<AuthService, 'db'> | undefined) {
	return (id: string, owner: string, epoch: number, use: 'upload' | 'print') =>
		Boolean(
			auth?.db
				.prepare(
					`SELECT k.id FROM slicer_keys k JOIN user u ON u.id=k.owner
					WHERE k.id=? AND k.owner=? AND k.epoch=? AND (k.expires=0 OR k.expires>?)
					AND (?='upload' OR k.can_print=1) AND u.authVersion=k.epoch AND u.role IN ('owner','operator')`
				)
				.get(id, owner, epoch, Date.now(), use)
		);
}

// Both browser and slicer uploads must supply a fresh authorization check.
export class UploadAuthorization extends Context.Service<
	UploadAuthorization,
	Effect.Effect<boolean, JobError>
>()('perilune/UploadAuthorization') {}
export class PublicAccess extends Context.Service<
	PublicAccess,
	Pick<
		AuthService,
		| 'publicLimit'
		| 'invitationInfo'
		| 'enroll'
		| 'requestReset'
		| 'resetPassword'
		| 'verifyEmail'
		| 'startPairing'
		| 'cancelPairing'
		| 'redeemPairing'
	>
>()('perilune/PublicAccess') {}

function operatorContext(auth: AuthService, identity: Identity) {
	const access = operator(auth, identity);
	return Context.make(Session, session(auth, identity)).pipe(
		Context.add(OperatorAccess, access),
		Context.add(UploadAuthorization, Effect.sync(access.actor.authorized))
	);
}

export function authority(service: AuthService | undefined) {
	// Kit imports these modules for prerendering without opening a database.
	const configured = () => service ?? error(503, 'Accounts unavailable.');
	return {
		public: () => {
			const auth = configured();
			return Context.make(PublicAccess, {
				publicLimit: (ip) => auth.publicLimit(ip),
				invitationInfo: (token) => auth.invitationInfo(token),
				enroll: (input) => auth.enroll(input),
				requestReset: (email, ip) => auth.requestReset(email, ip),
				resetPassword: (token, password) => auth.resetPassword(token, password),
				verifyEmail: (token) => auth.verifyEmail(token),
				startPairing: (name) => auth.startPairing(name),
				cancelPairing: (token) => auth.cancelPairing(token),
				redeemPairing: (token) => auth.redeemPairing(token)
			});
		},
		authenticated: (event: ExecutionEvent) => {
			const auth = configured();
			const identity = identityFor(event, auth);
			return Context.make(Session, session(auth, identity));
		},
		operator: (event: ExecutionEvent) =>
			operatorContext(configured(), identityFor(event, service, 'operator')),
		owner: (event: ExecutionEvent) => {
			const auth = configured();
			const identity = identityFor(event, auth, 'owner');
			return operatorContext(auth, identity).pipe(Context.add(OwnerAccess, owner(auth, identity)));
		}
	};
}

/** Short-lived operations such as device discovery are cancelled on session revocation too. */
export const sessionSignal = Effect.gen(function* () {
	const session = yield* Session;
	const lease = yield* Effect.acquireRelease(Effect.sync(session.watch), (value) =>
		Effect.sync(value.release)
	);
	return AbortSignal.any([yield* Effect.abortSignal, lease.signal]);
});
