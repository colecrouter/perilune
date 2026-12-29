import assert from 'node:assert/strict';
import { request } from 'playwright';
import { test } from 'vite-plus/test';
import { startInstallation } from '../e2e/fixtures/installation.ts';
import { authenticate } from '../scripts/smoke-auth-helper.mjs';
import { remoteCommand } from '../scripts/smoke-remote-helper.mjs';

test('enforces the upload-only slicer contract through the built app', async () => {
	const app = await startInstallation('simulator');
	const owner = await request.newContext();
	const base = app.origin;
	const gcode = '; synthetic slicer fixture\nG28\nG1 X10 Y10\n';
	try {
		await authenticate({ request: owner }, base, app.database);
		const issued = await remoteCommand(owner, base, 'integrations', 'createSlicerKey', {
			name: 'Upload only',
			canPrint: false
		});
		assert.equal(issued.status, 200);
		const { token, key } = issued.value;
		const headers = { 'X-Api-Key': token };
		const info = await fetch(base + '/server/info', { headers });
		assert.equal(info.status, 200);
		const roots = await fetch(base + '/server/files/roots', { headers });
		assert.deepEqual((await roots.json()).result, [{ name: 'gcodes', permissions: 'rw' }]);
		const form = () => {
			const data = new FormData();
			data.append('root', 'gcodes');
			data.append('print', 'false');
			data.append('file', new Blob([gcode]), 'slicer-bracket.gcode');
			return data;
		};
		const response = await fetch(base + '/server/files/upload', {
			method: 'POST',
			headers,
			body: form()
		});
		assert.equal(response.status, 200);
		const foreign = await fetch(base + '/server/files/upload', {
			method: 'POST',
			headers: { ...headers, Origin: 'https://evil.example' },
			body: form()
		});
		assert.equal(foreign.status, 403);
		assert.equal(
			(
				await fetch(base + '/server/files/upload', {
					method: 'POST',
					headers: { 'X-Api-Key': 'A'.repeat(43) },
					body: form()
				})
			).status,
			401
		);
		const uploaded = await response.json();
		assert.equal(uploaded.item.path, 'slicer-bracket.gcode');
		assert.deepEqual(uploaded.item, uploaded.result.item);
		const duplicate = await fetch(base + '/server/files/upload', {
			method: 'POST',
			headers,
			body: form()
		});
		assert.equal(duplicate.status, 200);
		const implicit = form();
		implicit.set('print', 'true');
		assert.equal(
			(await fetch(base + '/server/files/upload', { method: 'POST', headers, body: implicit }))
				.status,
			403
		);
		assert.equal(
			(await fetch(base + '/api/jobs/library', { headers })).status,
			401,
			'upload keys cannot read the library'
		);
		const deniedStart = await fetch(base + '/printer/print/start', {
			method: 'POST',
			headers: { ...headers, 'Content-Type': 'application/json' },
			body: JSON.stringify({ filename: 'slicer-bracket.gcode' })
		});
		assert.equal(deniedStart.status, 403, 'valid upload key lacks print permission');
		assert.match((await deniedStart.json()).error.message, /uploads only.*Upload only/);
		assert.equal(
			(
				await fetch(base + '/printer/print/start', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' }
				})
			).status,
			401
		);
		assert.equal(
			(
				await fetch(base + '/printer/print/start', {
					method: 'POST',
					headers: { 'X-Api-Key': 'A'.repeat(43), 'Content-Type': 'application/json' }
				})
			).status,
			401
		);

		const revoked = await remoteCommand(owner, base, 'integrations', 'revokeSlicerKey', key.id);
		assert.equal(revoked.status, 200);
		assert.equal((await fetch(base + '/server/info', { headers })).status, 401);
		assert.equal(
			(
				await fetch(base + '/printer/print/start', {
					method: 'POST',
					headers: { ...headers, 'Content-Type': 'application/json' }
				})
			).status,
			401
		);
	} catch (cause) {
		console.error(app.logs());
		throw cause;
	} finally {
		await owner.dispose();
		await app.close();
	}
}, 30_000);
