import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { previousSource, startupDiagnostic } from '../../stories/fixtures/klipper.ts';

export const fixtureKey = 'fixture-private-key';

// Synthetic Moonraker, only reachable on loopback. A restart takes effect separately
// from its acknowledgement, so tests can hold startup or lose the response.
export async function startPrinter() {
	const violations: string[] = [];
	const mutations: string[] = [];
	// An omitted assertion grants no mutations. Recheck after the app shuts down.
	let checked = 0;
	let printState = {
		print_stats: { state: 'standby', filename: '' },
		virtual_sdcard: { progress: 0 }
	};
	let eventtime = 1;
	const printer = {
		source: previousSource,
		reportPrint(state: 'printing' | 'complete', progress: number) {
			printState = {
				print_stats: { state, filename: 'fixture.gcode' },
				virtual_sdcard: { progress }
			};
			notify('notify_status_update', [printState, ++eventtime]);
		},
		uploads: [] as string[],
		restarts: 0,
		holdStartup: false,
		loseRestartResponse: false,
		repairExternally(source: string) {
			printer.source = source;
			startup = false;
			invalid = false;
			notify('notify_klippy_ready');
		},
		inspection: 'idle' as 'idle' | 'pending' | 'cancelled',
		assertTraffic(expectedMutations: readonly string[] = []) {
			assert.deepEqual(violations, [], 'Unexpected or unauthenticated printer traffic');
			assert.deepEqual(mutations, expectedMutations, 'Unexpected printer mutation attempts');
			checked = mutations.length;
		}
	};
	let startup = false;
	let invalid = false;
	const state = () => (startup ? 'startup' : invalid ? 'error' : 'ready');

	const server = createServer(async (request, response) => {
		const path = request.url ?? '';
		const method = request.method ?? '';
		// Count attempts before validating the request, including rejected uploads
		// and restarts whose acknowledgements we deliberately drop.
		if (method !== 'GET') mutations.push(`${method} ${path}`);
		const reply = (result: unknown) => {
			response.writeHead(200, { 'Content-Type': 'application/json' });
			response.end(JSON.stringify({ result }));
		};
		if (request.headers['x-api-key'] !== fixtureKey) {
			violations.push(`Invalid HTTP key for ${method} ${path}`);
			response.writeHead(401).end();
			return;
		}
		if (method === 'POST' && path === '/server/files/upload') {
			try {
				const chunks: Uint8Array[] = [];
				for await (const chunk of request) chunks.push(chunk);
				const form = await new Request('http://fixture.test', {
					method,
					headers: { 'Content-Type': request.headers['content-type'] ?? '' },
					body: Buffer.concat(chunks)
				}).formData();
				const file = form.get('file');
				if (form.get('root') !== 'config' || !(file instanceof File) || file.name !== 'printer.cfg')
					throw Error('Unexpected configuration target');
				printer.source = await file.text();
				printer.uploads.push(printer.source);
				reply({ item: { root: 'config', path: file.name } });
			} catch {
				response.writeHead(400).end();
			}
		} else if (method === 'POST' && path === '/printer/restart') {
			printer.restarts++;
			startup = true;
			invalid = printer.source.includes('bad:');
			notify('notify_klippy_disconnected');
			if (printer.loseRestartResponse) {
				printer.loseRestartResponse = false;
				startup = false;
				response.destroy();
			} else reply('ok');
		} else if (method !== 'GET') {
			violations.push(`Unexpected ${method} ${path}`);
			response.writeHead(405).end();
		} else if (path === '/server/info') {
			reply({ klippy_state: state() });
			if (startup && !printer.holdStartup) {
				startup = false;
				notify(invalid ? 'notify_klippy_shutdown' : 'notify_klippy_ready');
			}
		} else if (path === '/printer/info') {
			reply({
				state: state(),
				config_file: '/fixture/config/printer.cfg',
				state_message: invalid ? startupDiagnostic : 'Printer is ready'
			});
		} else if (path.startsWith('/printer/objects/query')) {
			reply({
				status: {
					print_stats: { state: 'standby' },
					idle_timeout: { state: 'Idle' },
					configfile: { save_config_pending: false, save_config_pending_items: {} },
					heaters: { available_heaters: ['extruder', 'heater_bed'] },
					manual_probe: { is_active: false },
					extruder: { target: 0 },
					heater_bed: { target: 0 }
				}
			});
		} else if (path === '/server/files/roots') {
			reply([{ name: 'config', path: '/fixture/config', permissions: 'rw' }]);
		} else if (path === '/server/files/list?root=config') {
			reply([{ path: 'printer.cfg', size: printer.source.length, permissions: 'rw', modified: 1 }]);
		} else if (path === '/server/files/list?root=gcodes') {
			reply([{ path: 'slow-inspection.gcode', size: 100, modified: 1 }]);
		} else if (path === '/server/files/metadata?filename=slow-inspection.gcode') {
			// Keep the read in flight until the requesting session ends.
			printer.inspection = 'pending';
			response.on('close', () => (printer.inspection = 'cancelled'));
		} else if (path === '/server/files/config/printer.cfg') response.end(printer.source);
		else response.writeHead(404).end();
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const sockets = new WebSocketServer({ server });
	function notify(method: string, params?: readonly unknown[]) {
		for (const socket of sockets.clients)
			socket.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
	}
	sockets.on('connection', (socket) => {
		let identified = false;
		socket.on('message', (bytes) => {
			const request = JSON.parse(
				(Array.isArray(bytes)
					? Buffer.concat(bytes)
					: Buffer.isBuffer(bytes)
						? bytes
						: Buffer.from(bytes)
				).toString('utf8')
			);
			const results: Record<string, unknown> = {
				'server.connection.identify': {},
				'server.info': { klippy_state: state() },
				'printer.objects.list': { objects: ['print_stats', 'virtual_sdcard'] },
				'printer.objects.subscribe': { eventtime, status: printState }
			};
			if (request.method === 'server.connection.identify')
				identified = request.params?.api_key === fixtureKey;
			const response = { jsonrpc: '2.0', id: request.id };
			if (
				!identified ||
				typeof request.method !== 'string' ||
				!Object.hasOwn(results, request.method)
			) {
				const message = identified
					? `Unexpected Moonraker RPC ${request.method}`
					: 'Missing or invalid Moonraker identification';
				violations.push(message);
				socket.send(JSON.stringify({ ...response, error: { code: -32601, message } }));
				return;
			}
			socket.send(JSON.stringify({ ...response, result: results[request.method] }));
		});
	});
	return Object.assign(printer, {
		url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/websocket`,
		async close() {
			for (const socket of sockets.clients) socket.terminate();
			await new Promise<void>((resolve) => sockets.close(() => resolve()));
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			assert.deepEqual(violations, [], 'Unexpected or unauthenticated printer traffic');
			assert.deepEqual(mutations.slice(checked), [], 'Unverified or late printer mutation');
		}
	});
}
