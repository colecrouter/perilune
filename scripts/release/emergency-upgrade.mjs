/** Submit emergency stops from pages an earlier build rendered. Synthetic printer only. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const [previous, candidate = '.'] = process.argv.slice(2);
if (!previous) throw Error('Usage: emergency-upgrade.mjs PREVIOUS_CHECKOUT [CANDIDATE_CHECKOUT]');
const directory = await mkdtemp(join(tmpdir(), 'perilune-emergency-'));
const database = join(directory, 'state.sqlite');
const evidence = resolve('test-results/emergency-upgrade');
await mkdir(evidence, { recursive: true });

const status = {
	toolhead: {
		position: [100, 100, 20, 0],
		extruder: 'extruder',
		axis_minimum: [0, 0, 0],
		axis_maximum: [220, 220, 250],
		homed_axes: 'xyz'
	},
	idle_timeout: { state: 'Printing' },
	manual_probe: { is_active: false },
	print_stats: { state: 'printing', filename: 'fixture.gcode', print_duration: 60 },
	virtual_sdcard: { progress: 0.4 },
	pause_resume: { is_paused: false },
	gcode_move: { position: [100, 100, 20, 0] },
	extruder: { temperature: 210, target: 210, can_extrude: true },
	heater_bed: { temperature: 60, target: 60 },
	configfile: { config: {}, save_config_pending: false, save_config_pending_items: {} }
};
let stops = 0;
const writes = [];
const state = () => (stops ? 'shutdown' : 'ready');
const upstream = createServer((request, response) => {
	response.setHeader('Content-Type', 'application/json');
	if (request.method !== 'GET') writes.push(request.url);
	if (request.method === 'POST' && request.url === '/printer/emergency_stop') {
		stops++;
		for (const socket of protocol.clients)
			socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'notify_klippy_shutdown', params: [] }));
		response.end(JSON.stringify({ result: 'ok' }));
	} else if (request.url === '/printer/info')
		response.end(JSON.stringify({ result: { state: state() } }));
	else response.writeHead(404).end('{}');
});
const protocol = new WebSocketServer({ server: upstream });
protocol.on('connection', (socket) =>
	socket.on('message', (bytes) => {
		const { id, method } = JSON.parse(bytes.toString());
		if (/script|print\.|restart|emergency/.test(method)) writes.push(method);
		const result =
			method === 'server.info'
				? { klippy_state: state() }
				: method === 'printer.objects.list'
					? { objects: Object.keys(status) }
					: method.startsWith('printer.objects.')
						? { status, eventtime: Date.now() }
						: {};
		socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
	})
);
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const { port } = reservation.address();
await new Promise((done) => reservation.close(done));
const base = `http://127.0.0.1:${port}`;

let app,
	browser,
	logs = '';
const start = async (cwd) => {
	app = spawn(process.execPath, ['scripts/server.mjs'], {
		cwd: resolve(cwd),
		env: {
			HOST: '127.0.0.1',
			PORT: String(port),
			PERILUNE_ORIGIN: base,
			PERILUNE_DATABASE: database,
			PERILUNE_MOONRAKER_URL: `ws://127.0.0.1:${upstream.address().port}/websocket`,
			PERILUNE_LIVE_CONTROLS: 'true'
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => (logs += chunk));
	for (let i = 0; ; i++) {
		try {
			if ((await fetch(base + '/health')).ok) return;
		} catch {}
		if (i > 100 || app.exitCode !== null) throw Error('Startup failed');
		await new Promise((done) => setTimeout(done, 100));
	}
};
const stop = async () => {
	if (!app || app.exitCode !== null) return;
	const closed = once(app, 'close');
	app.kill('SIGTERM');
	await closed;
};
try {
	await start(previous);
	browser = await chromium.launch({ headless: true });
	const context = await browser.newContext({ baseURL: base, serviceWorkers: 'block' });
	const setup = await context.newPage();
	await setup.goto('/setup');
	const token = execFileSync(process.execPath, ['scripts/auth.mjs', 'setup'], {
		cwd: resolve(previous),
		env: { PERILUNE_DATABASE: database },
		encoding: 'utf8'
	});
	const account = { email: 'owner@example.test', password: 'fixture-owner-password' };
	await setup.getByLabel('Setup token').fill(token.trim().split('\n').at(-1));
	await setup.getByLabel('Your name').fill('Fixture owner');
	await setup.getByLabel('Email', { exact: true }).fill(account.email);
	await setup.getByLabel('Password', { exact: true }).fill(account.password);
	await setup.getByRole('button', { name: 'Create account' }).click();
	await setup.getByRole('heading', { name: 'Welcome back' }).waitFor();
	await setup.getByLabel('Email', { exact: true }).fill(account.email);
	await setup.getByLabel('Password', { exact: true }).fill(account.password);
	await setup.getByRole('button', { name: 'Sign in', exact: true }).click();
	await setup.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
	await setup.close();

	// Hold one page per path through the upgrade.
	const open = async (path, javaScriptEnabled = true) => {
		const page = await (
			await browser.newContext({
				baseURL: base,
				javaScriptEnabled,
				serviceWorkers: 'block',
				viewport: { width: 390, height: 844 },
				storageState: await context.storageState()
			})
		).newPage();
		await page.goto(path);
		const form = page.locator('main form[action="/safety"]').last();
		if (javaScriptEnabled)
			await page.locator('main form[action="/safety"][data-enhanced="true"]').last().waitFor();
		const id = await form.locator('input[name="id"]').inputValue();
		return { page, form, id };
	};
	const strip = await open('/');
	const confirmation = await open('/safety?intent=emergency');
	const plain = await open('/safety?intent=emergency', false);
	const cooldown = await open('/safety?intent=cooldown');
	const plainCooldown = await open('/safety?intent=cooldown', false);
	assert.equal(stops, 0);

	await stop();
	const db = new DatabaseSync(database);
	// Authority belongs to the current account, not to the page that rendered the form.
	const role = (value) => db.prepare('UPDATE user SET role=?').run(value);
	const receipts = () =>
		db
			.prepare('SELECT id, record FROM safety_actions')
			.all()
			.map(({ id, record }) => ({
				id,
				...JSON.parse(record)
			}));
	const accepted = async (id, count) => {
		for (let i = 0; i < 100; i++) {
			if (receipts().find((row) => row.id === id)?.status === 'completed') break;
			await new Promise((done) => setTimeout(done, 50));
		}
		assert.equal(receipts().find((row) => row.id === id)?.status, 'completed');
		assert.equal(receipts().length, count);
		assert.equal(stops, count, 'Each confirmed stop reaches the printer once');
	};
	// The old client only issues a new ID once it has read an accepted receipt.
	const understood = async ({ page, form, id }) => {
		for (let i = 0; i < 100; i++) {
			if ((await form.locator('input[name="id"]').inputValue()) !== id) break;
			await new Promise((done) => setTimeout(done, 50));
		}
		assert.notEqual(await form.locator('input[name="id"]').inputValue(), id);
		assert.equal(await page.getByText('Submission could not be confirmed').count(), 0);
	};
	role('operator');
	await start(candidate);
	assert.equal(receipts().length, 0);

	const message = /Perilune was updated\. Nothing was submitted\./;
	for (const [name, held] of Object.entries({ cooldown, plainCooldown })) {
		await held.form.getByRole('button', { name: 'Turn off heaters' }).click();
		await held.page.getByText(message).waitFor();
		await held.page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true });
	}
	assert.equal(receipts().length, 0);

	await confirmation.form.getByRole('button', { name: 'Emergency stop' }).click();
	await understood(confirmation);
	await accepted(confirmation.id, 1);
	assert.equal(new URL(confirmation.page.url()).pathname, '/safety', 'The old page stays open');
	await confirmation.page.screenshot({ path: join(evidence, 'enhanced.png'), fullPage: true });

	await plain.form.getByRole('button', { name: 'Emergency stop' }).click();
	await plain.page.waitForURL(`**/safety/${plain.id}`);
	await accepted(plain.id, 2);
	await plain.page.reload();
	await plain.page.screenshot({ path: join(evidence, 'plain.png'), fullPage: true });
	await accepted(plain.id, 2);

	await strip.form.getByRole('button', { name: 'Emergency stop' }).click();
	await understood(strip);
	await accepted(strip.id, 3);
	await strip.page.screenshot({ path: join(evidence, 'strip.png') });
	assert.deepEqual(writes, Array(3).fill('/printer/emergency_stop'));
	db.close();
	console.log(
		'Emergency upgrade passed: retained Overview, enhanced and JavaScript-disabled confirmations each stop once as an operator; other retained actions submit nothing.'
	);
} catch (cause) {
	console.error(logs);
	throw cause;
} finally {
	await browser?.close();
	await stop();
	for (const socket of protocol.clients) socket.terminate();
	await new Promise((done) => upstream.close(done));
	await rm(directory, { recursive: true, force: true });
}
