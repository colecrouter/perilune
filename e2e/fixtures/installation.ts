import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureKey, startPrinter } from './printer.ts';

export type Connection = 'simulator' | 'read-only' | 'configuration';

// The app needs its canonical origin before it can bind. Only accept readiness
// from this child, never from an unrelated process responding on the same port.
async function availablePort() {
	const probe = createServer();
	probe.listen(0, '127.0.0.1');
	await once(probe, 'listening');
	const { port } = probe.address() as AddressInfo;
	await new Promise<void>((resolve) => probe.close(() => resolve()));
	return port;
}

export async function startInstallation(connection: Connection) {
	const resources = new AsyncDisposableStack();
	let logs = '';
	try {
		const directory = await mkdtemp(join(tmpdir(), 'perilune-browser-'));
		resources.defer(() => rm(directory, { recursive: true, force: true }));
		const database = join(directory, 'installation.sqlite');
		const printer = connection === 'simulator' ? null : await startPrinter();
		if (printer) resources.defer(() => printer.close());
		const port = await availablePort();
		const origin = `http://127.0.0.1:${port}`;
		// Deliberately do not inherit printer URLs, live flags, credentials or a user database.
		const child = spawn(process.execPath, ['scripts/server.mjs'], {
			env: {
				HOST: '127.0.0.1',
				PORT: String(port),
				PERILUNE_ORIGIN: origin,
				PERILUNE_DATABASE: database,
				PERILUNE_MOONRAKER_URL: printer?.url ?? '',
				PERILUNE_MOONRAKER_API_KEY: printer ? fixtureKey : '',
				PERILUNE_LIVE_CONFIGURATION: String(connection === 'configuration')
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});
		const ready = Promise.withResolvers<void>();
		const closed = new Promise<void>((resolve) =>
			child.once('close', () => {
				ready.reject(Error('Built app exited before startup'));
				resolve();
			})
		);
		let started = false;
		resources.defer(async () => {
			const requested =
				child.exitCode === null && child.signalCode === null && child.kill('SIGTERM');
			const deadline = setTimeout(() => child.kill('SIGKILL'), 12_000);
			await closed;
			clearTimeout(deadline);
			if (started && (!requested || child.exitCode !== 0 || child.signalCode)) {
				const status = child.signalCode ?? `exit code ${child.exitCode}`;
				const failure = requested ? 'App shutdown failed' : 'App exited before teardown';
				throw Error(`${failure} (${status})\n${logs}`);
			}
		});
		child.once('error', ready.reject);
		child.stderr.on('data', (chunk) => (logs += chunk));
		child.stdout.on('data', (chunk) => {
			logs += chunk;
			if (logs.includes('Perilune listening on ')) ready.resolve();
		});
		const timeout = setTimeout(
			() => ready.reject(Error('Timed out starting the built app')),
			20_000
		);
		try {
			await ready.promise;
			started = true;
		} finally {
			clearTimeout(timeout);
		}
		return { origin, database, printer, close: () => resources.disposeAsync(), logs: () => logs };
	} catch (cause) {
		await resources.disposeAsync();
		throw Error(`Could not start Perilune. Run vp run build first.\n${logs}`, { cause });
	}
}
