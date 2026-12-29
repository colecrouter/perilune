// Wire-level role and privacy checks for printer state and progressive forms.
// Visible access journeys run in e2e/access.spec.ts.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'playwright';
import { test } from 'vite-plus/test';
import { startInstallation } from '../e2e/fixtures/installation.ts';
import { authenticate } from '../scripts/smoke-auth-helper.mjs';
import {
	liveSnapshot,
	nativeForm,
	remoteCommand,
	remoteEndpoint
} from '../scripts/smoke-remote-helper.mjs';

test('keeps private printer state and form actions behind their access boundaries', async () => {
	const app = await startInstallation('simulator');
	const { origin, database } = app;
	const db = new DatabaseSync(database, { readOnly: true });
	const owner = await request.newContext();
	const guest = await request.newContext();
	const clients = { guest, owner };
	try {
		await authenticate({ request: owner }, origin, database);
		for (const role of ['operator', 'viewer']) {
			const client = (clients[role] = await request.newContext());
			const credentials = { email: `${role}@example.test`, password: `fixture-${role}-password` };
			const invitation = await remoteCommand(owner, origin, 'account', 'inviteAccount', { role });
			const enrollment = await remoteCommand(client, origin, 'access', 'accountEntry', {
				operation: 'enroll',
				token: new URL(invitation.value.url).hash.slice(1),
				name: `Fixture ${role}`,
				...credentials
			});
			assert.equal(enrollment.status, 200);
			const signIn = await client.post(`${origin}/api/auth/sign-in/email`, {
				headers: { Origin: origin },
				data: credentials
			});
			assert.equal(signIn.status(), 200);
		}
		const { operator, viewer } = clients;

		const post = (client, module, name, fields, headers) => {
			const { path, form } = nativeForm(module, name, fields);
			return client.post(origin + path, {
				headers: { Origin: origin, Accept: 'text/html', ...headers },
				form,
				maxRedirects: 0
			});
		};
		// Resuming a running print leaves a private receipt, diagnostic and notice.
		const receipt = crypto.randomUUID();
		const { job } = await liveSnapshot(operator, origin, 'getPrinter');
		const submitted = await post(operator, 'actions', 'submitActionForm', {
			id: receipt,
			accountId: db.prepare('SELECT id FROM user WHERE email=?').get('operator@example.test').id,
			intent: 'resume',
			filename: job.filename,
			runId: job.runId ?? ''
		});
		assert.equal(submitted.status(), 303, await submitted.text());
		const stored = () => db.prepare('SELECT status, message FROM actions WHERE id=?').get(receipt);
		for (let i = 0; i < 100 && stored().status !== 'failed'; i++)
			await new Promise((resolve) => setTimeout(resolve, 50));
		const { status: outcome, message: diagnostic } = stored();
		assert.equal(outcome, 'failed');
		assert.ok(diagnostic);

		const live = async (client) => [
			await liveSnapshot(client, origin, 'getPrinter'),
			(await liveSnapshot(client, origin, 'getDashboard')).printer
		];
		for (const path of ['/', '/controls', '/jobs', '/calibration', '/account', '/activity']) {
			const page = await viewer.get(origin + path);
			const html = await page.text();
			assert.ok(!html.includes(receipt) && !html.includes(diagnostic), `${path} exposes history`);
			if (path === '/') assert.ok(html.includes('orbital-bracket.gcode'), 'Viewers see the job');
		}
		for (const state of await live(viewer)) {
			assert.deepEqual(state.actions, []);
			assert.deepEqual(state.failureNotices, []);
			assert.equal(state.job.filename, 'orbital-bracket.gcode');
			assert.equal(typeof state.heaters.nozzle.current, 'number');
			assert.ok(!JSON.stringify(state).includes(diagnostic));
		}
		// Shared history reaches the owner, but the notice belongs to its operator.
		for (const [client, notices] of [
			[operator, [receipt]],
			[owner, []]
		])
			for (const state of await live(client)) {
				assert.ok(state.actions.some(({ id }) => id === receipt));
				assert.deepEqual(
					state.failureNotices.map(({ id }) => id),
					notices
				);
			}

		const pages = {
			'/configuration': { owner: 200, operator: 403, viewer: 403 },
			'/console': { owner: 200, operator: 200, viewer: 403 },
			'/filament': { owner: 200, operator: 200, viewer: 403 },
			'/activity': { owner: 200, operator: 200, viewer: 403 },
			'/recovery': { owner: 200, operator: 200, viewer: 403 },
			'/safety': { owner: 200, operator: 200, viewer: 403 },
			'/actions?intent=pause': { owner: 200, operator: 200, viewer: 403 }
		};
		for (const [path, roles] of Object.entries(pages))
			for (const [role, status] of Object.entries(roles)) {
				const response = await clients[role].get(origin + path);
				assert.equal(response.status(), status, `${role} ${path}`);
				if (role === 'viewer') assert.ok(!(await response.text()).includes(diagnostic), path);
			}

		const counts = () =>
			['actions', 'safety_actions'].map(
				(table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n
			);
		const before = counts();
		const id = crypto.randomUUID();
		const forms = [
			{
				module: 'actions',
				name: 'submitActionForm',
				fields: { id, intent: 'pause' },
				denied: ['guest', 'viewer']
			},
			{
				module: 'safety',
				name: 'emergencyStop',
				fields: { id, confirmed: 'true' },
				denied: ['guest', 'viewer']
			},
			{
				module: 'safety',
				name: 'submitSafetyAction',
				fields: { id, intent: 'cooldown', recoveryOf: id, confirmed: 'true' },
				denied: ['guest', 'viewer', 'operator']
			},
			{
				module: 'safety',
				name: 'reviewSafety',
				fields: { actionId: id, intent: 'review', confirmed: 'true' },
				denied: ['guest', 'viewer', 'operator']
			}
		];
		for (const { module, name, fields, denied } of forms) {
			for (const role of denied)
				assert.equal(
					(await post(clients[role], module, name, fields)).status(),
					role === 'guest' ? 401 : 403,
					`${role} ${name}`
				);
			const foreign = await post(owner, module, name, fields, { Origin: 'https://evil.example' });
			assert.equal(foreign.status(), 403, `cross-origin ${name}`);
			const unread = await owner.post(origin + remoteEndpoint(module, name), {
				headers: {
					Origin: 'https://evil.example',
					'Content-Type': 'application/x-sveltekit-formdata'
				},
				data: Buffer.alloc(8)
			});
			assert.equal(unread.status(), 403, `cross-origin enhanced ${name}`);
		}
		// Malformed safety forms explain themselves and never reach the safety queue.
		for (const { name, fields } of [
			{ name: 'emergencyStop', fields: { id } },
			{ name: 'emergencyStop', fields: { id: 'invalid', confirmed: 'true' } },
			{ name: 'submitSafetyAction', fields: { id, intent: 'emergency', confirmed: 'true' } },
			{ name: 'reviewSafety', fields: { actionId: id, intent: 'acknowledge', confirmed: 'true' } }
		])
			assert.equal((await post(owner, 'safety', name, fields)).status(), 400, name);
		// An operator is authorized to stop, but this simulator has no live safety service.
		const stop = await post(operator, 'safety', 'emergencyStop', { id, confirmed: 'true' });
		assert.equal(stop.status(), 409, await stop.text());
		// Older pages keep only their emergency stop, with the same authority and checks.
		const legacy = async (client, fields, headers) => {
			const reply = await client.post(origin + '/safety', {
				headers: { Origin: origin, Accept: 'text/html', ...headers },
				form: fields,
				maxRedirects: 0
			});
			return { status: reply.status(), text: await reply.text() };
		};
		const emergency = { id, intent: 'emergency', confirmed: 'true' };
		assert.equal((await legacy(guest, emergency)).status, 401);
		assert.equal((await legacy(viewer, emergency)).status, 403);
		assert.equal(
			(await legacy(operator, emergency, { Origin: 'https://evil.example' })).status,
			403
		);
		assert.equal((await legacy(operator, { ...emergency, confirmed: '' })).status, 400);
		assert.equal((await legacy(operator, { ...emergency, id: 'invalid' })).status, 400);
		for (const intent of ['stop', 'cooldown', 'abortProbe', 'restart', 'review', 'verify', '']) {
			const refused = await legacy(owner, { ...emergency, intent, actionId: id, recoveryOf: id });
			assert.equal(refused.status, 409, intent);
			assert.match(refused.text, /Perilune was updated\. Nothing was submitted\./);
		}
		// The older client can only unlock its form when a refusal arrives as a failure.
		const refused = await legacy(operator, emergency, {
			Accept: 'application/json',
			'x-sveltekit-action': 'true'
		});
		assert.equal(JSON.parse(refused.text).type, 'failure', refused.text);
		assert.deepEqual(counts(), before);
		console.log(
			'Access smoke passed: viewer privacy in SSR and live queries, personal notices, page status codes, form roles, origins and validation.'
		);
	} catch (cause) {
		console.error(app.logs());
		throw cause;
	} finally {
		db.close();
		await Promise.all(Object.values(clients).map((client) => client.dispose()));
		await app.close();
	}
}, 60_000);
