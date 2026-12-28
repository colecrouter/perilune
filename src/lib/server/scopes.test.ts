import { jobOperation } from './job-operation.js';
import { Effect, Layer } from 'effect';
import { RequestRuntime, type RequestExecutor } from 'sveltekit-effect/server';
import { expect, expectTypeOf, it } from 'vite-plus/test';
import { fixture, login, origin, password } from './auth/test-fixture.js';
import type { Identity } from './auth/service.js';
import {
	authority,
	OwnerAccess,
	OperatorAccess,
	PublicAccess,
	Session,
	UploadAuthorization
} from './authority.js';
import type { Public, Authenticated, Operator, Owner, Slicer } from './scopes.js';
import type {
	Controls,
	Observation,
	Catalog,
	ManageJobs,
	FilamentDiscovery,
	CameraDiscovery,
	ConsoleCommands,
	PersonalSettings,
	Uploads
} from './capabilities.js';
import type { SlicerAccess } from './slicer-http.js';
import { ConfigurationApplicationService } from './config-application-service.js';
import { ConfigurationError } from './config-service.js';
import { write } from './configuration-application-operations.js';
import type { submitPrinterAction } from './printer-actions.js';
import type { SqlClient } from 'effect/sql/SqlClient';
import type { PrinterService } from './printer-service.js';
import type { JobService } from './job-service.js';

// Import the production executors as types. Running this test must never start the printer.
type Services<T> = T extends RequestExecutor<infer R> ? R : never;
type Read = Services<typeof Authenticated>;
type Operate = Services<typeof Operator>;
type Administer = Services<typeof Owner>;
type Upload = Services<typeof Slicer>;

it('limits each executor to its audience and rejects privileged programs at type check time', () => {
	expectTypeOf<keyof typeof import('./scopes.js')>().toEqualTypeOf<
		| 'Public'
		| 'Authenticated'
		| 'Operator'
		| 'Owner'
		| 'Slicer'
		| 'health'
		| 'startApplication'
		| 'handleRequest'
		| 'printerUpdates'
		| 'dashboardUpdates'
		| 'consoleUpdates'
	>();
	expectTypeOf<Services<typeof Public>>().toEqualTypeOf<PublicAccess>();
	expectTypeOf<Read>().toEqualTypeOf<Session | Observation | Catalog | PersonalSettings>();
	expectTypeOf<Operate>().toEqualTypeOf<
		| Read
		| OperatorAccess
		| Controls
		| ManageJobs
		| FilamentDiscovery
		| ConsoleCommands
		| Uploads
		| UploadAuthorization
	>();
	expectTypeOf<Upload>().toEqualTypeOf<SlicerAccess | Uploads | UploadAuthorization>();
	expectTypeOf<
		Extract<Administer, SqlClient | PrinterService | JobService | SlicerAccess>
	>().toBeNever();
	expectTypeOf<Extract<Operate, CameraDiscovery>>().toBeNever();
	expectTypeOf<keyof ConsoleCommands['Service']>().toEqualTypeOf<'submit' | 'pin' | 'find'>();
	expectTypeOf<keyof Effect.Success<FilamentDiscovery['Service']>>().toEqualTypeOf<
		'ready' | 'capability'
	>();
	expectTypeOf<Parameters<Uploads['Service']['upload']>>().toEqualTypeOf<[string, Uint8Array]>();
	expectTypeOf<Parameters<ManageJobs['Service']['remove']>>().toEqualTypeOf<[string]>();
	expectTypeOf<Parameters<Controls['Service']['submit']>['length']>().toEqualTypeOf<1>();
	type Recover = Effect.Services<ReturnType<typeof write>>;
	type Submit = Effect.Services<ReturnType<typeof submitPrinterAction>>;
	expectTypeOf<Recover>().toExtend<Administer>();
	expectTypeOf<Recover>().not.toExtend<Operate>();
	expectTypeOf<Submit>().toExtend<Operate>();
	expectTypeOf<Submit>().not.toExtend<Read>();
	expectTypeOf<Submit>().not.toExtend<Upload>();
});

it('validates every invocation before its handler and invalidates queued actors and leases', async () => {
	const f = fixture();
	const runtime = RequestRuntime.make();
	try {
		f.setup();
		const accounts = {} as Record<'owner' | 'operator' | 'viewer', Identity>;
		for (const role of ['owner', 'operator', 'viewer'] as const) {
			const token =
				role === 'owner'
					? 'setup-fixture'
					: new URL(f.service.invite(accounts.owner.user.id, role)).hash.slice(1);
			const email = role + '@example.test';
			await f.service.enroll({ token, name: role, email, password });
			accounts[role] = await login(f.service, email);
		}
		const access = authority(f.service);
		const event = { locals: {} as App.Locals, request: new Request(origin) };
		await runtime.runRequest(event, async () => {
			const bound = runtime.for(event);
			const operate = bound.withRequestContext(access.operator);
			const manage = bound.withRequestContext(access.owner);
			let calls = 0;
			const mutation = manage.handler(function* () {
				calls++;
				return (yield* OwnerAccess).actor;
			});
			expect(
				await bound.withRequestContext(access.public).runPromise(PublicAccess)
			).not.toHaveProperty('db');
			await expect(mutation()).rejects.toMatchObject({ status: 401 });
			event.locals.identity = accounts.viewer;
			await expect(operate.runPromise(Effect.void)).rejects.toMatchObject({ status: 403 });
			await expect(mutation()).rejects.toMatchObject({ status: 403 });
			event.locals.identity = accounts.operator;
			const operator = await operate.runPromise(OperatorAccess);
			expect(operator.actor.id).toEqual(accounts.operator.user.id);
			await expect(mutation()).rejects.toMatchObject({ status: 403 });
			expect(calls).toBe(0);
			event.locals.identity = accounts.owner;
			const actor = await mutation();
			expect(actor.authorized()).toBe(true);
			const lease = (await manage.runPromise(Session)).watch();
			try {
				f.service.db.prepare('DELETE FROM session WHERE id=?').run(accounts.owner.session.id);
				f.service.sweep();
				expect(lease.signal.aborted).toBe(true);
				expect(actor.authorized()).toBe(false);
				await expect(mutation()).rejects.toMatchObject({ status: 401 });
				expect(calls).toBe(1);
				expect(operator.actor.authorized()).toBe(true);
			} finally {
				lease.release();
			}
		});
	} finally {
		await runtime.dispose();
		f.close();
	}
});

it('composes the real recovery command with only its owner and service dependencies', async () => {
	const calls: string[] = [];
	const denied = Effect.die('Unexpected operation');
	const layer = Layer.succeed(ConfigurationApplicationService, {
		status: () => denied,
		reviewPending: () => denied,
		acceptExternal: () => denied,
		snapshot: () => denied,
		check: (id, actor) => {
			calls.push('read ' + id + ' by ' + actor.id);
			return Effect.fail(new ConfigurationError({ message: 'Printer disconnected.' }));
		},
		submit: () => denied
	});
	const run = (input: Record<string, unknown>) =>
		Effect.runPromise(
			write(input).pipe(
				Effect.provide(layer),
				Effect.provideService(OwnerAccess, {
					actor: { id: 'test', name: 'Test', role: 'owner', authorized: () => true },
					invite: unexpected,
					revokeAccount: unexpected,
					revokeInvite: unexpected,
					testMail: unexpected,
					createReset: unexpected,
					revokeReset: unexpected
				})
			)
		);
	function unexpected(): never {
		throw Error('Unexpected account operation');
	}
	await expect(run({ action: 'revert', id: 'one', revertOf: 'zero' })).rejects.toMatchObject({
		status: 400
	});
	expect(calls).toEqual([]);
	await expect(run({ action: 'check', id: 'zero' })).rejects.toMatchObject({
		status: 409,
		body: { message: 'Printer disconnected.' }
	});
	expect(calls).toEqual(['read zero by test']);
});

it('waits for interrupted job finalizers before disposing request resources', async () => {
	const f = fixture();
	const runtime = RequestRuntime.make();
	const started = Promise.withResolvers<void>();
	const finishing = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let disposed = false;
	try {
		f.setup();
		const email = 'lifetime@example.test';
		await f.service.enroll({ token: 'setup-fixture', name: 'Owner', email, password });
		const identity = await login(f.service, email);
		const event = { locals: { identity }, request: new Request(origin) };
		const reader = runtime.withRequestContext(authority(f.service).authenticated);
		const work = Effect.gen(function* () {
			started.resolve();
			return yield* Effect.never;
		}).pipe(
			Effect.ensuring(
				Effect.promise(() => {
					finishing.resolve();
					return release.promise;
				})
			)
		);
		const request = runtime.runRequest(event, () =>
			reader.for(event).runPromise(jobOperation(work))
		);
		const stopped = expect(request).rejects.toBeDefined();
		await started.promise;
		const shutdown = runtime.dispose().then(() => {
			disposed = true;
		});
		await finishing.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(disposed).toBe(false);
		release.resolve();
		await Promise.all([stopped, shutdown]);
		expect(disposed).toBe(true);
	} finally {
		release.resolve();
		await runtime.dispose();
		f.close();
	}
});
