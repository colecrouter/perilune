// Only wire-level checks live here. The visible editor and recovery journeys run
// against this same isolated installation in e2e/configuration-*.spec.ts.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request } from 'playwright';
import { test } from 'vite-plus/test';
import { startInstallation } from '../e2e/fixtures/installation.ts';
import { authenticate } from '../scripts/smoke-auth-helper.mjs';
import {
	decodeRemote,
	remoteEndpoint,
	remoteCommand,
	remoteQuery
} from '../scripts/smoke-remote-helper.mjs';

test('serves the reference artifact and enforces configuration access boundaries', async () => {
	const app = await startInstallation('read-only');
	const { origin, database, printer } = app;
	const guest = await request.newContext();
	const owner = await request.newContext();
	const operator = await request.newContext();
	try {
		const referenceResponse = await remoteQuery(guest, origin, 'reference', 'getKlipperReference');
		assert.equal(referenceResponse.status, 200);
		assert.ok(!/immutable|max-age=[1-9]/.test(referenceResponse.headers['cache-control'] ?? ''));
		const reference = referenceResponse.value;
		const artifact = decodeRemote(
			JSON.parse(
				await readFile(
					'build/prerendered' + remoteEndpoint('reference', 'getKlipperReference'),
					'utf8'
				)
			).data
		);
		assert.deepEqual(
			reference,
			artifact,
			'Serves the build artifact without a runtime upstream fetch'
		);
		assert.equal(reference.schemaVersion, 1);
		assert.ok(reference.options.length > 500);
		assert.match(reference.source.revision, /^[a-f0-9]{40}$/);
		assert.ok(!JSON.stringify(reference).includes('fixture-private-config'));

		await authenticate({ request: owner }, origin, database);
		const invitation = await remoteCommand(owner, origin, 'account', 'inviteAccount', {
			role: 'operator'
		});
		assert.equal(invitation.status, 200);
		const { url } = invitation.value;
		const credentials = { email: 'operator@example.test', password: 'fixture-operator-password' };
		const enrollment = await remoteCommand(operator, origin, 'access', 'accountEntry', {
			operation: 'enroll',
			token: new URL(url).hash.slice(1),
			name: 'Fixture operator',
			...credentials
		});
		assert.equal(enrollment.status, 200);
		const signIn = await operator.post(`${origin}/api/auth/sign-in/email`, {
			headers: { Origin: origin },
			data: credentials
		});
		assert.equal(signIn.status(), 200);
		const denied = await operator.get(origin + '/configuration');
		assert.equal(denied.status(), 403);
		const html = await denied.text();
		assert.match(html, /Owner access required/);
		assert.ok(!html.includes('fixture-private-config'));

		const query = (client, name, arg) => remoteQuery(client, origin, 'configuration', name, arg);
		const command = (client, name, input, options) =>
			remoteCommand(client, origin, 'configuration', name, input, options);
		const file = { file: 'printer.cfg' };
		const source = (await query(owner, 'readConfiguration', file)).value;
		assert.equal(source.text, printer.source);
		const change = {
			id: crypto.randomUUID(),
			path: file.file,
			expectedVersion: source.version,
			text: source.text + '# changed'
		};
		const review = {
			id: change.id,
			expectedVersion: change.expectedVersion,
			confirmedReview: true
		};
		const apply = { ...change, action: 'apply', confirmedRestart: true };
		for (const [client, status] of [
			[guest, 401],
			[operator, 403]
		]) {
			assert.equal((await query(client, 'readConfiguration', {})).status, status);
			assert.equal((await query(client, 'readConfiguration', file)).status, status);
			assert.equal((await query(client, 'getConfigurationDocument', file.file)).status, status);
			assert.equal((await query(client, 'getConfigurationRecovery')).status, status);
			assert.equal((await query(client, 'reviewPendingConfiguration')).status, status);
			assert.equal(
				(await query(client, 'getConfigurationSnapshot', { snapshot: change.id, side: 'before' }))
					.status,
				status
			);
			assert.equal((await command(client, 'saveConfiguration', change)).status, status);
			assert.equal((await command(client, 'applyConfiguration', apply)).status, status);
			assert.equal((await command(client, 'acceptExternalConfiguration', review)).status, status);
		}
		for (const [name, input] of [
			['saveConfiguration', change],
			['acceptExternalConfiguration', review],
			['applyConfiguration', apply]
		]) {
			const crossOrigin = await command(owner, name, input, {
				headers: { Origin: 'https://example.invalid' }
			});
			assert.equal(crossOrigin.status, 403);
			assert.equal(
				(await command(owner, name, input)).status,
				409,
				'Read-only printer refuses writes'
			);
		}
		printer.assertTraffic();
		console.log(
			'Configuration protocol passed. Public reference, protected reads and mutations, CSRF and read-only enforcement.'
		);
	} catch (cause) {
		console.error(app.logs());
		throw cause;
	} finally {
		await Promise.all([guest.dispose(), owner.dispose(), operator.dispose(), app.close()]);
	}
}, 30_000);
