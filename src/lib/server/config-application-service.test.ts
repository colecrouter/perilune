import { CurrentTransformer } from 'effect/sql/Statement';
import { pendingConfigurationText } from './pending-configuration.js';
import { resolveConfigSources } from './config-sources.js';
import { printerInterlock } from './printer-admission.js';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { Effect, Layer, ManagedRuntime, SubscriptionRef } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import {
	ConfigurationApplicationService,
	ConfigurationApplicationServiceLive,
	ConfigurationApplicationSettings
} from './config-application-service.js';
import {
	ConfigurationService,
	ConfigurationServiceLive,
	ConfigurationSettings,
	type ConfigActor
} from './config-service.js';
import { PrinterService } from './printer-service.js';
import type { ConfigApplication } from '#lib/domain/config-application.js';
import type { TemperatureSample } from '#lib/domain/temperature.js';
import { initialLiveSnapshot } from '#lib/domain/printer.js';
const owner: ConfigActor = { id: 'owner', name: 'Owner', authorized: () => true };
function revokingOwner(when = () => true): ConfigActor {
	let valid = true;
	return {
		...owner,
		authorized: () => {
			// Pass the synchronous guard, then revoke before the awaited I/O resumes.
			if (when()) queueMicrotask(() => (valid = false));
			return valid;
		}
	};
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const f of cleanup.splice(0).reverse()) await f();
});
async function fixture() {
	const f = {
		text: '[printer]\nmax_velocity: 200\n',
		uploads: 0,
		restarts: 0,
		ticks: 0,
		error: false,
		dropped: false,
		noTransition: false,
		serverStartupOnly: false,
		transient: false,
		pending: false,
		manifest: { probe: { z_offset: '1.250' } },
		saves: 0,
		changePendingOnRead: false,
		mainPath: '/private/config/printer.cfg',
		target: 0,
		manualProbe: false,
		extraTarget: 0,
		beforeRead: undefined as ((path: string) => Promise<void>) | undefined,
		uploadAck: undefined as (() => Promise<void>) | undefined
	};
	const server = createServer((request, response) => {
		void (async () => {
			response.setHeader('Content-Type', 'application/json');
			let result: unknown;
			if (request.method === 'GET' && f.beforeRead) await f.beforeRead(request.url ?? '');
			if (request.url === '/server/files/roots')
				result = [{ name: 'config', path: '/private/config', permissions: 'rw' }];
			else if (request.url === '/server/files/list?root=config')
				result = [{ path: 'printer.cfg', size: f.text.length, modified: 1, permissions: 'rw' }];
			else if (request.url === '/server/files/config/printer.cfg') {
				if (f.changePendingOnRead) {
					f.manifest.probe.z_offset = '2.500';
					f.changePendingOnRead = false;
				}
				response.end(f.text);
				return;
			} else if (request.url?.startsWith('/printer/objects/query'))
				result = {
					status: {
						print_stats: { state: 'standby' },
						idle_timeout: { state: 'Idle' },
						configfile: { save_config_pending: f.pending, save_config_pending_items: f.manifest },
						heaters: { available_heaters: ['extruder', 'heater_bed', 'heater_generic chamber'] },
						manual_probe: { is_active: f.manualProbe },
						'heater_generic chamber': { target: f.extraTarget },
						extruder: { target: f.target },
						heater_bed: { target: 0 }
					}
				};
			else if (request.url === '/printer/info')
				result = {
					state: f.ticks > 0 ? 'startup' : f.error ? 'error' : 'ready',
					config_file: f.mainPath,
					state_message: f.error
						? "Option 'bad' is not valid in section 'printer'"
						: 'Printer is ready'
				};
			else if (request.url === '/printer/gcode/script') {
				let body = '';
				for await (const part of request) body += part;
				if (JSON.parse(body).script !== 'SAVE_CONFIG') throw Error('unexpected script');
				f.saves++;
				const sources = await resolveConfigSources('printer.cfg', ['printer.cfg'], async () => ({
					path: 'printer.cfg',
					text: f.text,
					version: f.text,
					source: 'moonraker',
					backups: [],
					updatedAt: 0
				}));
				f.text = pendingConfigurationText(f.text, sources, f.manifest);
				f.pending = false;
				f.ticks = 2;
				if (f.dropped) {
					request.socket.destroy();
					return;
				}
				result = 'ok';
			} else if (request.url === '/server/info') {
				if (f.transient) {
					f.transient = false;
					response.statusCode = 503;
					response.end('{}');
					return;
				}
				result = {
					klippy_state:
						f.serverStartupOnly || f.ticks-- > 0 ? 'startup' : f.error ? 'error' : 'ready'
				};
			} else if (request.url === '/server/files/upload') {
				const chunks: Uint8Array[] = [];
				for await (const chunk of request) chunks.push(chunk);
				const body = new Request('http://fixture.test', {
					method: 'POST',
					headers: { 'Content-Type': String(request.headers['content-type']) },
					body: new Blob([Uint8Array.from(Buffer.concat(chunks))])
				});
				const form = await body.formData();
				f.text = await (form.get('file') as File).text();
				f.uploads++;
				if (f.dropped) {
					f.dropped = false;
					request.socket.destroy();
					return;
				}
				await f.uploadAck?.();
				result = { item: { path: 'printer.cfg', root: 'config' } };
			} else if (request.url === '/printer/restart') {
				f.restarts++;
				f.pending = false;
				f.manifest = {} as typeof f.manifest;
				if (f.dropped) {
					request.socket.destroy();
					return;
				}
				f.ticks = f.noTransition ? 0 : 2;
				f.error = f.text.includes('bad:');
				result = 'ok';
			} else {
				response.statusCode = 404;
				result = {};
			}
			response.end(JSON.stringify({ result }));
		})().catch(() => {
			response.statusCode = 500;
			response.end('{}');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address() as { port: number };
	cleanup.push(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	return { f, url: `ws://127.0.0.1:${address.port}/websocket` };
}
async function app(
	url: string,
	filename = ':memory:',
	enabled = true,
	klipperWorkingDirectory?: string,
	discardEnabled?: boolean
) {
	const database = SqliteClient.layer({ filename });
	const settings = Layer.succeed(ConfigurationSettings, {
		moonrakerUrl: url,
		requestTimeoutMs: 500,
		klipperWorkingDirectory
	});
	const config = ConfigurationServiceLive.pipe(Layer.provide(settings), Layer.provide(database));
	const state = await Effect.runPromise(SubscriptionRef.make(initialLiveSnapshot()));
	const printer = Layer.succeed(PrinterService, {
		state,
		temperatureHistory: await Effect.runPromise(SubscriptionRef.make<TemperatureSample[]>([])),
		submit: () => Effect.die('Unused'),
		setConnection: () => Effect.void,
		reset: Effect.void,
		ingest: () => Effect.void
	});
	const runtime = ManagedRuntime.make(
		ConfigurationApplicationServiceLive.pipe(
			Layer.provideMerge(config),
			Layer.provide(settings),
			Layer.provide(printer),
			Layer.provide(
				Layer.succeed(ConfigurationApplicationSettings, {
					enabled,
					discardEnabled,
					verifyMs: 160,
					pollMs: 10
				})
			),
			Layer.provideMerge(database)
		)
	);
	cleanup.push(() => runtime.dispose());
	const service = await runtime.runPromise(ConfigurationApplicationService);
	const fileService = await runtime.runPromise(ConfigurationService);
	const read = () => runtime.runPromise(fileService.read('printer.cfg', owner));
	const status = () => runtime.runPromise(service.status(owner));
	const seed = async (
		before: string,
		after: string,
		details: Pick<ConfigApplication, 'mode' | 'phase' | 'writeVerified' | 'revertOf'> & {
			message?: string;
			diagnostic?: string | null;
		}
	) => {
		const id = randomUUID();
		const record = {
			id,
			path: 'printer.cfg',
			target: createHash('sha256').update(url).digest('hex'),
			message: 'Fixture',
			diagnostic: null,
			createdAt: Date.now(),
			updatedAt: Date.now(),
			...details
		};
		const sql = await runtime.runPromise(SqlClient);
		await runtime.runPromise(
			sql`INSERT INTO config_applications(id,actor_id,fingerprint,record,before_text,after_text,expires_at) VALUES(${id},${owner.id},'fixture',${JSON.stringify(record)},${before},${after},${Date.now() + 30000})`
		);
		return id;
	};
	const applyRequest = async (text: string, id = randomUUID()) => {
		const current = await read();
		return {
			id,
			path: current.path,
			text,
			expectedVersion: current.version,
			confirmedRestart: true as const
		};
	};
	const submit = async (text: string, id = randomUUID(), actor = owner) =>
		runtime.runPromise(service.submit(await applyRequest(text, id), actor));
	const terminal = async () => {
		await expect
			.poll(
				async () =>
					['queued', 'writing', 'restarting'].includes((await status()).application?.phase ?? ''),
				{ timeout: 4000 }
			)
			.toBe(false);
		return (await status()).application!;
	};
	return { runtime, service, status, read, seed, applyRequest, submit, terminal, state };
}
it('persists snapshots before dispatch, verifies fresh startup, deduplicates, and reverts exact bytes', async () => {
	const { f, url } = await fixture(),
		a = await app(url),
		before = f.text,
		id = randomUUID();
	const request = await a.applyRequest(before.replace('200', '180'), id);
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(await a.runtime.runPromise(a.service.snapshot(id, 'before', owner))).toBe(before);
	const verified = await a.terminal();
	expect(verified.phase).toBe('ready');
	expect(await a.runtime.runPromise(a.service.check(id, owner))).toEqual(verified);
	expect((await a.status()).application).toEqual(verified);
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(f.uploads).toBe(1);
	expect(f.restarts).toBe(1);
	await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: id, confirmedRestart: true }, owner)
	);
	expect((await a.terminal()).phase).toBe('ready');
	expect(f.text).toBe(before);
	expect(f.restarts).toBe(2);
});
it('revalidates the owner after reading recovery records, including ready checks and duplicates', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	const request = await a.applyRequest(f.text + '# reviewed\n');
	await a.runtime.runPromise(a.service.submit(request, owner));
	const verified = await a.terminal();
	expect(verified.phase).toBe('ready');
	await expect(a.runtime.runPromise(a.service.check(request.id, revokingOwner()))).rejects.toThrow(
		'authorized owner'
	);
	await expect(a.runtime.runPromise(a.service.submit(request, revokingOwner()))).rejects.toThrow(
		'authorized owner'
	);
	await expect(
		a.runtime.runPromise(a.service.snapshot('missing', 'before', revokingOwner()))
	).rejects.toThrow('authorized owner');
	expect((await a.status()).application).toEqual(verified);
	expect([f.uploads, f.restarts, f.saves]).toEqual([1, 1, 0]);
});
it('withholds receipts on revocation during admission or recovery persistence and releases the reservation', async () => {
	const { f, url } = await fixture(),
		a = await app(url),
		id = randomUUID();
	const revokeDuringWrite = () => {
		let inspected = false;
		f.beforeRead = async (path) => {
			if (path === '/printer/info') inspected = true;
		};
		return revokingOwner(() => inspected);
	};
	await expect(a.submit(f.text + '# reviewed\n', id, revokeDuringWrite())).rejects.toThrow(
		'authorized owner'
	);
	expect(await a.terminal()).toMatchObject({ id, phase: 'error', outcomeReason: 'not-dispatched' });
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(false);
	// Now lose the acknowledgement of a separate, dispatched change. A check
	// can update this operation, but only if authority survives the SQL write.
	f.dropped = true;
	const sent = await a.submit(f.text + '# dispatched\n');
	const prior = await a.terminal();
	expect(prior.phase).toBe('unknown');
	await expect(a.runtime.runPromise(a.service.check(sent.id, revokeDuringWrite()))).rejects.toThrow(
		'authorized owner'
	);
	// The session ended before the check committed, so the previous result is intact.
	expect((await a.status()).application).toEqual(prior);
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect([f.uploads, f.restarts, f.saves]).toEqual([1, 0, 0]);
});
it.each(['upload', 'restart-only restore'])(
	'expires a delayed %s during worker preflight without dispatching or retaining the reservation',
	async (operation) => {
		const { f, url } = await fixture(),
			a = await app(url),
			id = randomUUID(),
			before = f.text;
		const restore = operation === 'restart-only restore';
		const now = Date.now.bind(Date);
		const clock = vi.spyOn(Date, 'now');
		try {
			f.beforeRead = async (path) => {
				if (path !== (restore ? '/printer/info' : '/server/files/config/printer.cfg')) return;
				const current = (await a.status()).application;
				if (current?.id === id && current.phase === (restore ? 'restarting' : 'queued'))
					clock.mockImplementation(() => now() + 30_000);
			};
			if (restore) {
				const revertOf = await a.seed(before + '# replaced\n', before, {
					mode: 'revert',
					phase: 'error',
					writeVerified: true,
					revertOf: randomUUID()
				});
				await a.runtime.runPromise(
					a.service.submit({ id, revertOf, confirmedRestart: true }, owner)
				);
			} else {
				await a.submit(before + '# reviewed\n', id);
			}
			const expired = await a.terminal();
			expect(expired).toMatchObject({
				id,
				phase: 'error',
				message: expect.stringContaining('expired before dispatch')
			});
			expect(await a.runtime.runPromise(a.service.check(id, owner))).toEqual(expired);
			expect(expired.outcomeReason).toBe('not-dispatched');
			expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
			expect(f.text).toBe(before);
			expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(false);
		} finally {
			clock.mockRestore();
		}
	}
);
it('keeps a lost restart acknowledgement unknown when the upload crossed the dispatch deadline', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	const now = Date.now.bind(Date);
	const clock = vi.spyOn(Date, 'now');
	try {
		f.uploadAck = async () => {
			clock.mockImplementation(() => now() + 30_000);
			f.dropped = true;
		};
		const request = await a.applyRequest(f.text + '# reviewed\n');
		const submit = () => a.runtime.runPromise(a.service.submit(request, owner));
		await submit();
		const interrupted = await a.terminal();
		expect(interrupted).toMatchObject({ phase: 'unknown', writeVerified: true });
		expect(await submit()).toEqual(interrupted);
		expect([f.uploads, f.restarts, f.saves]).toEqual([1, 1, 0]);
		expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	} finally {
		clock.mockRestore();
	}
});
it('keeps complete startup errors available and refuses to overwrite external edits on revert', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	const saved = await a.submit(f.text + 'bad: 1\n');
	const result = await a.terminal();
	expect(result.phase).toBe('error');
	expect(result.diagnostic).toContain("Option 'bad'");
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	f.text += '# changed elsewhere\n';
	await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: saved.id, confirmedRestart: true }, owner)
	);
	const reverted = await a.terminal();
	// The refused restore did not resolve the original failure.
	expect(reverted.phase).toBe('unknown');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect(f.uploads).toBe(1);
	expect(reverted.message).toContain('changed');
});
it('clears stale diagnostics and write verification when a read-only check sees different bytes', async () => {
	const { f, url } = await fixture(),
		a = await app(url),
		before = f.text;
	const saved = await a.submit(before + 'bad: 1\n');
	expect(await a.terminal()).toMatchObject({ phase: 'error', writeVerified: true });
	f.error = false;
	f.text = before + '# external edit\n';
	const check = () => a.runtime.runPromise(a.service.check(saved.id, owner));
	expect(await check()).toMatchObject({
		phase: 'unknown',
		outcomeReason: 'external-edit',
		diagnostic: null,
		writeVerified: false
	});
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	f.text = before;
	const previous = await check();
	expect(previous).toMatchObject({ phase: 'error', diagnostic: null, writeVerified: false });
	expect(previous.outcomeReason).toBe('previous-file');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	await expect(
		a.runtime.runPromise(
			a.service.submit({ id: randomUUID(), confirmedRestart: true, revertOf: saved.id }, owner)
		)
	).rejects.toThrow('verified write');
	expect([f.uploads, f.restarts]).toEqual([1, 1]);
});
it('does not replay a dropped upload acknowledgement and permits explicit read-only reconciliation', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.dropped = true;
	const saved = await a.submit(f.text.replace('200', '180'));
	const interrupted = await a.terminal();
	expect(interrupted.phase).toBe('unknown');
	expect(interrupted.message).not.toContain('fetch failed');
	expect(f.uploads).toBe(1);
	expect(f.restarts).toBe(0);
	await expect(a.submit(f.text + '# next\n')).rejects.toThrow('unknown');
	const checked = await a.runtime.runPromise(a.service.check(saved.id, owner));
	expect(checked.writeVerified).toBe(true);
	expect(checked.phase).toBe('error');
	expect(f.uploads).toBe(1);
});
it('never treats a transport error followed by unchanged ready state as restart verification', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.noTransition = true;
	f.transient = true;
	await a.submit(f.text.replace('200', '180'));
	expect((await a.terminal()).phase).toBe('unknown');
	expect(f.restarts).toBe(1);
});
it('fences disabled, revoked, heated and pending-autosave submissions before writes', async () => {
	const { f, url } = await fixture(),
		disabled = await app(url, ':memory:', false);
	await expect(disabled.submit(f.text + '# draft\n')).rejects.toThrow('disabled');
	const a = await app(url);
	f.target = 200;
	await expect(a.submit(f.text + '# draft\n')).rejects.toThrow('heaters');
	f.target = 0;
	f.pending = true;
	await expect(a.submit(f.text + '# draft\n')).rejects.toThrow('SAVE_CONFIG');
	f.pending = false;
	let valid = true;
	await a.submit(f.text + '# draft\n', randomUUID(), { ...owner, authorized: () => valid });
	valid = false;
	expect((await a.terminal()).phase).toBe('error');
	expect(f.uploads).toBe(0);
	await expect(
		a.runtime.runPromise(
			a.service.snapshot('missing', 'before', { ...owner, authorized: () => false })
		)
	).rejects.toThrow('owner');
});
it('recovers interrupted records as unknown across process restarts without replaying commands', async () => {
	const { f, url } = await fixture();
	const directory = await mkdtemp(join(tmpdir(), 'perilune-recovery-test-'));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));
	const filename = join(directory, 'state.sqlite'),
		a = await app(url, filename);
	const before = f.text;
	const id = await a.seed(before, before + '# staged\n', {
		mode: 'apply',
		phase: 'writing',
		writeVerified: false,
		revertOf: null
	});
	await a.runtime.dispose();
	const b = await app(url, filename);
	expect((await b.status()).application?.phase).toBe('unknown');
	expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBe(true);
	await expect(b.submit(f.text + '# next\n')).rejects.toThrow('unknown');
	expect(f.uploads).toBe(0);
	expect(f.restarts).toBe(0);
	expect(await b.runtime.runPromise(b.service.snapshot(id, 'before', owner))).toBe(before);
});
it.each(
	[
		{
			match: 'previous-file',
			message:
				'The previous file is currently on disk. No command was replayed. Review printer state before continuing.'
		},
		{
			match: 'submitted-file',
			message:
				'Saved bytes match this operation. A fresh successful restart has not been verified. You can restore the previous file.'
		}
	].flatMap((match) =>
		[null, 'Earlier startup failed.'].map((diagnostic) => ({ ...match, diagnostic }))
	)
)(
	'keeps alpha.2 $match recovery locked during upgrade with diagnostic $diagnostic',
	async ({ match, message, diagnostic }) => {
		const { f, url } = await fixture();
		const directory = await mkdtemp(join(tmpdir(), 'perilune-recovery-upgrade-'));
		cleanup.push(() => rm(directory, { recursive: true, force: true }));
		const filename = join(directory, 'state.sqlite');
		const a = await app(url, filename);
		const before = f.text;
		const after = before + '# submitted\n';
		const id = await a.seed(before, after, {
			mode: 'apply',
			phase: 'error',
			// Alpha.2 could retain a verified upload even after the previous
			// contents had been put back outside the application.
			writeVerified: true,
			revertOf: null,
			diagnostic,
			message
		});
		await a.runtime.dispose();
		if (match === 'submitted-file') f.text = after;
		f.manifest = {} as typeof f.manifest;
		const b = await app(url, filename);
		expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBe(true);
		expect((await b.status()).application).toMatchObject({
			id,
			phase: 'error',
			outcomeReason: match,
			diagnostic,
			writeVerified: match === 'submitted-file'
		});
		if (match === 'previous-file') {
			await expect(
				b.runtime.runPromise(
					b.service.submit({ id: randomUUID(), revertOf: id, confirmedRestart: true }, owner)
				)
			).rejects.toThrow('verified write');
		}
		await expect(b.submit(f.text + '# new\n')).rejects.toThrow('Finish configuration recovery');
		const current = await b.read();
		if (diagnostic) {
			await expect(
				b.runtime.runPromise(
					b.service.acceptExternal(
						{ id, expectedVersion: current.version, confirmedReview: true },
						owner
					)
				)
			).rejects.toThrow('Check the saved file');
			expect(await b.runtime.runPromise(b.service.check(id, owner))).toMatchObject({
				diagnostic: null,
				outcomeReason: match,
				writeVerified: match === 'submitted-file'
			});
		}
		await b.runtime.runPromise(
			b.service.acceptExternal(
				{ id, expectedVersion: current.version, confirmedReview: true },
				owner
			)
		);
		expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBe(false);
		expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
	}
);
it.each(['expired', 'empty diagnostic', 'refused restore'] as const)(
	'preserves the alpha.2 dispatch decision on upgrade for %s',
	async (scenario) => {
		const { f, url } = await fixture();
		const directory = await mkdtemp(join(tmpdir(), 'perilune-recovery-upgrade-'));
		cleanup.push(() => rm(directory, { recursive: true, force: true }));
		const filename = join(directory, 'state.sqlite');
		const a = await app(url, filename);
		const before = f.text;
		const after = before + '# submitted\n';
		const startup =
			scenario === 'expired'
				? null
				: await a.seed(before, after, {
						mode: 'apply',
						phase: 'error',
						writeVerified: true,
						revertOf: null,
						diagnostic: '',
						message:
							'File saved, but Klipper reported an error. Review the diagnostic or restore the previous file.'
					});
		const id =
			scenario === 'empty diagnostic'
				? startup!
				: await a.seed(startup ? after : before, startup ? before : after, {
						mode: startup ? 'revert' : 'apply',
						phase: 'error',
						writeVerified: false,
						revertOf: startup,
						message: 'This operation expired before dispatch. Review a fresh request.'
					});
		await a.runtime.dispose();
		if (startup) f.text = after;
		const b = await app(url, filename);
		const busy = async () =>
			Boolean((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy);
		expect(await busy()).toBe(Boolean(startup));
		const upgraded = (await b.status()).application!;
		if (scenario === 'empty diagnostic')
			expect(upgraded.diagnostic).toBe('Klipper reported a startup error.');
		if (scenario === 'refused restore') expect(upgraded.phase).toBe('unknown');
		const checked = await b.runtime.runPromise(b.service.check(id, owner));
		if (!startup) {
			expect(checked).toEqual(upgraded);
			expect(checked.outcomeReason).toBe('not-dispatched');
		}
		expect(await busy()).toBe(Boolean(startup));
		expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
	}
);
it('rolls back partial admission when snapshot retention fails, leaving no orphan queue or reservation', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	await a.runtime.runPromise(
		Effect.flatMap(SqlClient, (sql) =>
			Effect.gen(function* () {
				for (let i = 0; i < 20; i++)
					yield* sql`INSERT INTO config_applications(id,actor_id,fingerprint,record,before_text,after_text,expires_at) VALUES(${randomUUID()},'fixture','fixture',${JSON.stringify({ phase: 'ready' })},'','',0)`;
				yield* sql`CREATE TRIGGER fail_retention BEFORE DELETE ON config_applications BEGIN SELECT RAISE(ABORT,'fixture retention failure'); END`;
			})
		)
	);
	await expect(a.submit(f.text + '# new\n')).rejects.toThrow('storage');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(false);
	expect(f.uploads).toBe(0);
	await a.runtime.runPromise(Effect.flatMap(SqlClient, (sql) => sql`DROP TRIGGER fail_retention`));
	await a.submit(f.text + '# new\n');
	expect((await a.terminal()).phase).toBe('ready');
});
it('a verified restore cannot be toggled back, and an explicit restore retry skips an already-restored upload', async () => {
	const { f, url } = await fixture(),
		a = await app(url),
		before = f.text;
	const applied = await a.submit(before.replace('200', '180'));
	await a.terminal();
	f.noTransition = true;
	const restore = await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: applied.id, confirmedRestart: true }, owner)
	);
	expect((await a.terminal()).phase).toBe('unknown');
	expect(f.text).toBe(before);
	await a.runtime.runPromise(a.service.check(restore.id, owner));
	f.noTransition = false;
	const retry = await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: restore.id, confirmedRestart: true }, owner)
	);
	expect((await a.terminal()).phase).toBe('ready');
	expect(f.text).toBe(before);
	expect(f.uploads).toBe(2);
	await expect(
		a.runtime.runPromise(
			a.service.submit({ id: randomUUID(), revertOf: retry.id, confirmedRestart: true }, owner)
		)
	).rejects.toThrow('latest');
});

it('does not mistake an old ready response during Moonraker startup for a completed restart', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.noTransition = true;
	f.serverStartupOnly = true;
	await a.submit(f.text.replace('200', '180'));
	expect((await a.terminal()).phase).toBe('unknown');
	expect(f.restarts).toBe(1);
});

it('emergency epoch prevents restarting Klipper after a delayed upload acknowledgement', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	f.uploadAck = () => held;
	await a.submit(f.text.replace('200', '180'));
	await expect.poll(() => f.uploads).toBe(1);
	printerInterlock(a.state).interrupt();
	release();
	await a.terminal();
	expect(f.restarts).toBe(0);
});

it('rejects fresh manual probes and additional configured heaters before writes', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.manualProbe = true;
	await expect(a.submit(f.text + '# reviewed\n')).rejects.toThrow('manual-probe');
	f.manualProbe = false;
	f.extraTarget = 40;
	await expect(a.submit(f.text + '# reviewed\n')).rejects.toThrow('heaters');
	expect(f.uploads).toBe(0);
	expect(f.restarts).toBe(0);
});
it('reviews all pending settings, sends SAVE_CONFIG once, verifies exact bytes and supports revert', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.pending = true;
	const calibrationRun = randomUUID();
	await a.runtime.runPromise(
		SubscriptionRef.update(a.state, (s) => ({
			...s,
			liveZ: {
				session: {
					id: calibrationRun,
					ownerId: 'owner',
					ownerName: 'Owner',
					version: 2,
					stage: 'staged' as const,
					method: 'probe' as const,
					z: null,
					candidate: 1.25,
					setting: 'probe.z_offset',
					startedAt: Date.now(),
					expiresAt: Date.now() + 60000,
					message: null
				}
			}
		}))
	);
	const review = await a.runtime.runPromise(a.service.reviewPending(owner));
	expect(review.manifest).toEqual(f.manifest);
	const request = {
		id: randomUUID(),
		pending: review.fingerprint,
		sources: review.sources,
		confirmedRestart: true as const
	};
	await a.runtime.runPromise(a.service.submit(request, owner));
	const result = await a.terminal();
	expect(result).toMatchObject({
		phase: 'ready',
		mode: 'calibration',
		writeVerified: true,
		calibrationRun
	});
	expect(f.saves).toBe(1);
	expect(f.uploads).toBe(0);
	expect(f.restarts).toBe(0);
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(f.saves).toBe(1);
	await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: result.id, confirmedRestart: true }, owner)
	);
	expect(await a.terminal()).toMatchObject({ phase: 'ready', mode: 'revert', calibrationRun });
	expect(f.text).toBe('[printer]\nmax_velocity: 200\n');
});
it('rejects changed pending manifests and source dependencies without saving', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.pending = true;
	const review = await a.runtime.runPromise(a.service.reviewPending(owner));
	f.manifest.probe.z_offset = '2.000';
	await expect(
		a.runtime.runPromise(
			a.service.submit(
				{
					id: randomUUID(),
					pending: review.fingerprint,
					sources: review.sources,
					confirmedRestart: true
				},
				owner
			)
		)
	).rejects.toThrow('Pending settings changed');
	f.manifest.probe.z_offset = '1.250';
	f.text += '# external change\n';
	await expect(
		a.runtime.runPromise(
			a.service.submit(
				{
					id: randomUUID(),
					pending: review.fingerprint,
					sources: review.sources,
					confirmedRestart: true
				},
				owner
			)
		)
	).rejects.toThrow('sources changed');
	expect(f.saves).toBe(0);
});
it('does not replay SAVE_CONFIG after a lost acknowledgement and verifies bytes only through recovery', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.pending = true;
	f.dropped = true;
	const review = await a.runtime.runPromise(a.service.reviewPending(owner));
	await a.runtime.runPromise(
		a.service.submit(
			{
				id: randomUUID(),
				pending: review.fingerprint,
				sources: review.sources,
				confirmedRestart: true
			},
			owner
		)
	);
	const result = await a.terminal();
	expect(result.phase).toBe('unknown');
	expect(result.writeVerified).toBe(false);
	expect(f.saves).toBe(1);
	expect(await a.runtime.runPromise(a.service.check(result.id, owner))).toMatchObject({
		writeVerified: true,
		phase: 'unknown'
	});
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect(f.saves).toBe(1);
});

it('rechecks pending settings after source reads immediately before SAVE_CONFIG', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.pending = true;
	const review = await a.runtime.runPromise(a.service.reviewPending(owner));
	await a.runtime.runPromise(
		a.service.submit(
			{
				id: randomUUID(),
				pending: review.fingerprint,
				sources: review.sources,
				confirmedRestart: true
			},
			owner
		)
	);
	f.changePendingOnRead = true;
	expect((await a.terminal()).phase).toBe('error');
	expect(f.saves).toBe(0);
});

it('refuses pending saves when Klipper main file is outside the configuration root', async () => {
	const { f, url } = await fixture(),
		a = await app(url);
	f.pending = true;
	f.mainPath = '/etc/printer.cfg';
	await expect(a.runtime.runPromise(a.service.reviewPending(owner))).rejects.toThrow('outside');
	expect(f.saves).toBe(0);
});

it('resolves relative Klipper paths only with an explicit trusted process working directory', async () => {
	for (const cwd of [undefined, 'relative', '/unsafe\npath']) {
		const { f, url } = await fixture(),
			a = await app(url, ':memory:', true, cwd);
		f.pending = true;
		f.mainPath = 'config/printer.cfg';
		await expect(a.runtime.runPromise(a.service.reviewPending(owner))).rejects.toThrow(
			'working directory'
		);
	}
	const { f, url } = await fixture(),
		a = await app(url, ':memory:', true, '/private');
	f.pending = true;
	f.mainPath = 'config/printer.cfg';
	expect((await a.runtime.runPromise(a.service.reviewPending(owner))).path).toBe('printer.cfg');
	f.mainPath = '../etc/printer.cfg';
	await expect(a.runtime.runPromise(a.service.reviewPending(owner))).rejects.toThrow('outside');
});

it('does not associate a calibration save with a mismatched or non-staged Z result', async () => {
	for (const mismatch of ['value', 'setting', 'stage'] as const) {
		const { f, url } = await fixture(),
			a = await app(url);
		f.pending = true;
		await a.runtime.runPromise(
			SubscriptionRef.update(a.state, (s) => ({
				...s,
				liveZ: {
					session: {
						id: randomUUID(),
						ownerId: 'owner',
						ownerName: 'Owner',
						version: 2,
						stage: mismatch === 'stage' ? ('resolved' as const) : ('staged' as const),
						method: 'probe' as const,
						z: null,
						candidate: mismatch === 'value' ? 9 : 1.25,
						setting: mismatch === 'setting' ? 'stepper_z.position_endstop' : 'probe.z_offset',
						startedAt: Date.now(),
						expiresAt: Date.now() + 60000,
						message: null
					}
				}
			}))
		);
		const review = await a.runtime.runPromise(a.service.reviewPending(owner));
		await a.runtime.runPromise(
			a.service.submit(
				{
					id: randomUUID(),
					pending: review.fingerprint,
					sources: review.sources,
					confirmedRestart: true
				},
				owner
			)
		);
		expect((await a.terminal()).calibrationRun).toBeUndefined();
		expect(f.saves).toBe(1);
	}
});

it('permits snapshot recovery after a fresh startup error despite stale pre-restart motion telemetry', async () => {
	const { f, url } = await fixture();
	const a = await app(url);
	const before = f.text;
	const saved = await a.submit(before + 'bad: 1\n');
	expect((await a.terminal()).phase).toBe('error');
	await a.runtime.runPromise(
		SubscriptionRef.update(a.state, (state) => ({
			...state,
			motion: { ...state.motion, busy: true, calibration: true },
			job: { ...state.job, state: 'printing' as const }
		}))
	);
	await a.runtime.runPromise(
		a.service.submit({ id: randomUUID(), revertOf: saved.id, confirmedRestart: true }, owner)
	);
	expect((await a.terminal()).phase).toBe('ready');
	expect(f.text).toBe(before);
});

async function discardFixture(options: { enabled?: boolean; discardEnabled?: boolean } = {}) {
	const { f, url } = await fixture();
	f.pending = true;
	const a = await app(url, ':memory:', options.enabled ?? true, undefined, options.discardEnabled);
	const review = await a.runtime.runPromise(a.service.reviewPending(owner));
	const request = {
		id: randomUUID(),
		pending: review.fingerprint,
		sources: review.sources,
		confirmedRestart: true as const,
		discard: true as const
	};
	return { f, url, a, request };
}
it('discards reviewed pending changes with one restart and no saved-file write when saving is disabled', async () => {
	const { f, a, request } = await discardFixture({ enabled: false, discardEnabled: true });
	const before = f.text;
	expect(await a.status()).toMatchObject({ enabled: false, discardEnabled: true });
	await expect(
		a.runtime.runPromise(a.service.submit({ ...request, discard: undefined }, owner))
	).rejects.toThrow('disabled');
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(await a.terminal()).toMatchObject({
		phase: 'ready',
		mode: 'discard',
		writeVerified: false
	});
	expect(f.restarts).toBe(1);
	expect(f.saves).toBe(0);
	expect(f.uploads).toBe(0);
	expect(f.text).toBe(before);
	expect(f.pending).toBe(false);
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(f.restarts).toBe(1);
	await expect(
		a.runtime.runPromise(
			a.service.submit({ id: randomUUID(), revertOf: request.id, confirmedRestart: true }, owner)
		)
	).rejects.toThrow();
});
it('rejects changed pending state, disabled discard and revoked owners before a restart', async () => {
	const { f, a, request } = await discardFixture({ enabled: false, discardEnabled: false });
	await expect(a.runtime.runPromise(a.service.submit(request, owner))).rejects.toThrow('disabled');
	expect(f.restarts).toBe(0);
	const other = await discardFixture();
	other.f.manifest.probe.z_offset = '2.0';
	await expect(
		other.a.runtime.runPromise(other.a.service.submit(other.request, owner))
	).rejects.toThrow('changed');
	await expect(
		other.a.runtime.runPromise(
			other.a.service.submit(other.request, { ...owner, authorized: () => false })
		)
	).rejects.toThrow('authorized');
	expect(other.f.restarts).toBe(0);
});
it('keeps a lost discard acknowledgement unknown without replay and checks pending state separately', async () => {
	const { f, a, request } = await discardFixture();
	f.dropped = true;
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(await a.terminal()).toMatchObject({
		phase: 'unknown',
		mode: 'discard',
		writeVerified: false
	});
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(f.restarts).toBe(1);
	expect(f.saves).toBe(0);
	expect(f.uploads).toBe(0);
	expect(await a.runtime.runPromise(a.service.check(request.id, owner))).toMatchObject({
		phase: 'ready',
		writeVerified: false
	});
	expect(f.restarts).toBe(1);
});
it('requires fresh startup verification and never reheats during discard', async () => {
	const { f, a, request } = await discardFixture();
	f.noTransition = true;
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(await a.terminal()).toMatchObject({ phase: 'unknown', mode: 'discard' });
	expect(f.restarts).toBe(1);
	expect(f.target).toBe(0);
	expect(f.extraTarget).toBe(0);
});

it('keeps discard recovery unknown when the pending flag contradicts nonempty settings', async () => {
	const { f, a, request } = await discardFixture();
	f.dropped = true;
	await a.runtime.runPromise(a.service.submit(request, owner));
	expect(await a.terminal()).toMatchObject({ phase: 'unknown' });
	f.pending = false;
	f.manifest = { probe: { z_offset: '3.0' } };
	expect(await a.runtime.runPromise(a.service.check(request.id, owner))).toMatchObject({
		phase: 'unknown',
		writeVerified: false
	});
	expect((await a.runtime.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect(f.restarts).toBe(1);
	f.manifest = {} as typeof f.manifest;
	expect(await a.runtime.runPromise(a.service.check(request.id, owner))).toMatchObject({
		phase: 'ready',
		writeVerified: false
	});
	expect(f.restarts).toBe(1);
});
it('releases an externally repaired file only after a fresh owner review and preserves the unverified outcome', async () => {
	const { f, url } = await fixture();
	const directory = await mkdtemp(join(tmpdir(), 'perilune-external-'));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));
	const filename = join(directory, 'recovery.sqlite');
	const a = await app(url, filename);
	const before = f.text;
	const proposed = before + 'bad: 1\n';
	const { id } = await a.submit(proposed);
	expect(await a.terminal()).toMatchObject({ phase: 'error' });
	f.text = before + '# independently repaired\n';
	f.error = false;
	const expectedVersion = createHash('sha256').update(f.text).digest('hex');
	const review = { id, expectedVersion, confirmedReview: true as const };
	const accept = (actor = owner) => a.runtime.runPromise(a.service.acceptExternal(review, actor));
	await expect(accept()).rejects.toThrow('outside changes');
	expect(await a.runtime.runPromise(a.service.check(id, owner))).toMatchObject({
		phase: 'unknown',
		outcomeReason: 'external-edit'
	});
	await expect(
		a.runtime.runPromise(a.service.acceptExternal({ ...review, id: randomUUID() }, owner))
	).rejects.toThrow('latest');
	await expect(accept(revokingOwner())).rejects.toThrow('owner');
	await expect(
		a.runtime.runPromise(
			a.service.acceptExternal({ ...review, confirmedReview: false as never }, owner)
		)
	).rejects.toThrow('Review');
	f.error = true;
	await expect(accept()).rejects.toThrow('ready');
	f.error = false;
	f.serverStartupOnly = true;
	await expect(accept()).rejects.toThrow('Moonraker');
	f.serverStartupOnly = false;
	f.target = 100;
	await expect(accept()).rejects.toThrow('heaters');
	f.target = 0;
	f.pending = true;
	await expect(accept()).rejects.toThrow('pending');
	f.pending = false;
	f.manifest = { probe: { z_offset: '1.100' } };
	await expect(accept()).rejects.toThrow('pending');
	f.manifest = {} as typeof f.manifest;
	const reviewed = f.text;
	f.text += '# another edit\n';
	await expect(accept()).rejects.toThrow('saved file changed');
	f.text = reviewed;
	expect((await a.status()).application?.phase).toBe('unknown');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	const result = await accept();
	expect(result).toMatchObject({
		phase: 'reviewed',
		writeVerified: false,
		outcomeReason: 'external-edit',
		externalReview: { version: expectedVersion, owner: owner.id }
	});
	expect(await accept()).toEqual(result);
	expect(await a.runtime.runPromise(a.service.check(id, owner))).toEqual(result);
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(false);
	await a.runtime.dispose();
	const b = await app(url, filename);
	expect((await b.status()).application).toEqual(result);
	expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBeFalsy();
	expect(await b.runtime.runPromise(b.service.snapshot(id, 'before', owner))).toBe(before);
	expect(await b.runtime.runPromise(b.service.snapshot(id, 'after', owner))).toBe(proposed);
	await expect(
		b.runtime.runPromise(
			b.service.submit({ id: randomUUID(), revertOf: id, confirmedRestart: true }, owner)
		)
	).rejects.toThrow('verified write');
	expect(f.text).toBe(reviewed);
	expect([f.uploads, f.restarts, f.saves]).toEqual([1, 1, 0]);
});

it('keeps the configuration hold when authority or the safety epoch changes during review', async () => {
	for (const change of ['revoke', 'safety']) {
		const { f, url } = await fixture();
		const a = await app(url);
		const id = await a.seed('before', 'after', {
			phase: 'unknown',
			mode: 'revert',
			writeVerified: false,
			revertOf: randomUUID()
		});
		await a.runtime.runPromise(a.service.check(id, owner));
		f.manifest = {} as typeof f.manifest;
		let valid = true;
		f.beforeRead = async (path) => {
			if (path !== '/server/files/config/printer.cfg') return;
			if (change === 'revoke') valid = false;
			else printerInterlock(a.state).interrupt();
		};
		await expect(
			a.runtime.runPromise(
				a.service.acceptExternal(
					{
						id,
						expectedVersion: createHash('sha256').update(f.text).digest('hex'),
						confirmedReview: true
					},
					{ ...owner, authorized: () => valid }
				)
			)
		).rejects.toThrow();
		expect((await a.status()).application?.phase).toBe('unknown');
		expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
		expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
	}
});

it.each(['previous-file', 'submitted-file'] as const)(
	'can review a manual repair matching the %s snapshot without certifying a restart',
	async (match) => {
		const { f, url } = await fixture();
		const directory = await mkdtemp(join(tmpdir(), 'perilune-manual-repair-'));
		cleanup.push(() => rm(directory, { recursive: true, force: true }));
		const filename = join(directory, 'recovery.sqlite');
		const a = await app(url, filename);
		const before = f.text;
		const after = before + '# submitted\n';
		const id = await a.seed(before, after, {
			phase: 'unknown',
			mode: 'apply',
			writeVerified: false,
			revertOf: null
		});
		f.text = match === 'previous-file' ? before : after;
		f.manifest = {} as typeof f.manifest;
		expect(await a.runtime.runPromise(a.service.check(id, owner))).toMatchObject({
			phase: 'error',
			outcomeReason: match
		});
		expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
		await a.runtime.dispose();
		const b = await app(url, filename);
		expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBe(true);
		await expect(b.submit(f.text + '# new work\n')).rejects.toThrow('recovery');
		const expectedVersion = createHash('sha256').update(f.text).digest('hex');
		expect(
			await b.runtime.runPromise(
				b.service.acceptExternal({ id, expectedVersion, confirmedReview: true }, owner)
			)
		).toMatchObject({
			phase: 'reviewed',
			writeVerified: false,
			outcomeReason: match
		});
		expect((await Effect.runPromise(SubscriptionRef.get(b.state))).configurationBusy).toBe(false);
		expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
	}
);

it('binds a reopened review to the exact current revision even after its snapshot match changes', async () => {
	const { f, url } = await fixture();
	const a = await app(url);
	const before = f.text;
	const id = await a.seed(before, before + '# submitted\n', {
		mode: 'apply',
		phase: 'unknown',
		writeVerified: false,
		revertOf: null
	});
	f.manifest = {} as typeof f.manifest;
	f.text = before + '# independent\n';
	expect(await a.runtime.runPromise(a.service.check(id, owner))).toMatchObject({
		outcomeReason: 'external-edit'
	});
	const accept = (text: string) =>
		a.runtime.runPromise(
			a.service.acceptExternal(
				{
					id,
					confirmedReview: true,
					expectedVersion: createHash('sha256').update(text).digest('hex')
				},
				owner
			)
		);
	const stale = f.text;
	f.text = before;
	await expect(accept(stale)).rejects.toThrow('saved file changed');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect(await accept(before)).toMatchObject({ phase: 'reviewed', outcomeReason: 'previous-file' });
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(false);
	expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
});

it('rolls back an external review if its preflight expires while waiting to record it', async () => {
	const { f, url } = await fixture();
	const a = await app(url);
	const id = await a.seed('before', 'after', {
		phase: 'unknown',
		mode: 'apply',
		writeVerified: false,
		revertOf: null
	});
	await a.runtime.runPromise(a.service.check(id, owner));
	f.manifest = {} as typeof f.manifest;
	const expectedVersion = createHash('sha256').update(f.text).digest('hex');
	const clock = vi.spyOn(performance, 'now');
	try {
		const review = a.service.acceptExternal({ id, expectedVersion, confirmedReview: true }, owner);
		const delayed = review.pipe(
			Effect.provideService(CurrentTransformer, (statement) => {
				if (statement.compile()[0].includes('UPDATE config_applications')) {
					f.text += '# another external edit\n';
					clock.mockReturnValue(performance.now() + 6_000);
				}
				return Effect.succeed(statement);
			})
		);
		await expect(a.runtime.runPromise(delayed)).rejects.toThrow('expired');
	} finally {
		clock.mockRestore();
	}
	expect((await a.status()).application?.phase).toBe('unknown');
	expect((await Effect.runPromise(SubscriptionRef.get(a.state))).configurationBusy).toBe(true);
	expect([f.uploads, f.restarts, f.saves]).toEqual([0, 0, 0]);
});
