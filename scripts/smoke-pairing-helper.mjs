import { remoteQuery, remoteCommand } from './smoke-remote-helper.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

export async function testPairing(owner, base, directory, filename) {
	const approver = await owner.newPage();
	const keyResponse = await remoteCommand(owner.request, base, 'integrations', 'createSlicerKey', {
		canPrint: false,
		name: 'Pairing integration'
	});
	assert.equal(keyResponse.status, 200);
	const integration = keyResponse.value;
	let device = await chromium.launchPersistentContext(join(directory, 'paired-browser'), {
		headless: true,
		serviceWorkers: 'block',
		viewport: { width: 320, height: 844 }
	});
	try {
		let page = await device.newPage();
		await page.goto(`${base}/login`);
		const entryScript = '**/_app/immutable/entry/start*.js';
		const heldScripts = [];
		let releaseScripts = false;
		await page.route(entryScript, async (route) => {
			if (!releaseScripts) await new Promise((resolve) => heldScripts.push(resolve));
			await route.continue();
		});
		const pairingLink = page.getByRole('link', { name: 'Sign in with another browser' });
		const destination = await pairingLink.getAttribute('href');
		assert.equal(destination, '/pair/start');
		await page.goto(new URL(destination, base).href, { waitUntil: 'commit' });
		await page.getByRole('button', { name: 'Get pairing code' }).waitFor();
		assert.equal(
			await page.getByRole('button', { name: 'Get pairing code' }).isDisabled(),
			true,
			'Pairing cannot submit before its handler is hydrated'
		);
		releaseScripts = true;
		for (const release of heldScripts) release();
		const pairingStarted = page.waitForResponse(
			(response) =>
				response.url().includes('/pairBrowser') && response.request().method() === 'POST'
		);
		await page.getByRole('button', { name: 'Get pairing code' }).click();
		const pairingResult = await (await pairingStarted).json();
		assert.equal(pairingResult.type, 'result', JSON.stringify(pairingResult));
		const code = await page.locator('.code').innerText();
		assert.match(code, /^[0-9A-F]{10}$/);
		assert.equal(
			await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
			false
		);
		await page.screenshot({ path: 'test-results/pairing-mobile.png', fullPage: true });
		// Poll traffic and approval share an address. Waiting devices must not lock approval out.
		for (let i = 0; i < 45; i++) {
			const response = await remoteCommand(device.request, base, 'pairing', 'pairBrowser', {
				operation: 'poll',
				token: 'A'.repeat(43)
			});
			assert.equal(response.status, 400);
		}
		await approver.goto(`${base}/pair`);
		await approver.getByLabel('Pairing code').fill(code);
		await approver.getByRole('button', { name: 'Check code' }).click();
		await approver.getByRole('heading', { name: 'My browser' }).waitFor();
		await approver
			.getByLabel('Link to an integration', { exact: true })
			.selectOption(integration.key.id);
		await approver.getByRole('button', { name: 'Approve browser' }).click();
		await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
		const cookies = await device.cookies();
		const cookie = cookies.find((cookie) => cookie.name.endsWith('.session_token'));
		assert.ok(cookie?.httpOnly);
		assert.ok(cookie.expires > Date.now() / 1000 + 89 * 86400);
		await device.close();
		device = await chromium.launchPersistentContext(join(directory, 'paired-browser'), {
			headless: true,
			serviceWorkers: 'block'
		});
		page = await device.newPage();
		await page.goto(base);
		await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
		const browsers = (await remoteQuery(owner.request, base, 'integrations', 'getIntegrations'))
			.value.browsers;
		assert.equal(browsers.length, 1);
		assert.equal(browsers[0].integrationId, integration.key.id);
		assert.equal(browsers[0].current, false);
		const deviceBrowsers = (
			await remoteQuery(device.request, base, 'integrations', 'getIntegrations')
		).value;
		assert.equal(deviceBrowsers.browsers[0].current, true);
		// Direct documents include private summaries, never the one-time slicer credential.
		const integrationDocument = await owner.request.get(base + '/account?section=integrations');
		const integrationHtml = await integrationDocument.text();
		assert.equal(integrationDocument.status(), 200);
		assert.ok(integrationHtml.includes('Pairing integration'));
		assert.ok(integrationHtml.includes('My browser'));
		assert.ok(!integrationHtml.includes(integration.token));
		const approvalHtml = await (await owner.request.get(base + '/pair')).text();
		assert.ok(approvalHtml.includes('Pairing integration'));
		assert.ok(!approvalHtml.includes(integration.token));

		const db = new DatabaseSync(filename);
		try {
			// Age the fixed-lifetime session; ordinary reads must not renew its cookie.
			db.prepare('UPDATE session SET expiresAt=? WHERE id=?').run(
				Date.now() + 5 * 86400_000,
				browsers[0].id
			);
		} finally {
			db.close();
		}
		const renewed = await remoteQuery(device.request, base, 'integrations', 'getIntegrations');
		assert.equal(renewed.status, 200);
		assert.equal(renewed.headers['set-cookie'], undefined);
		const expiryDb = new DatabaseSync(filename);
		try {
			assert.ok(
				Number(
					expiryDb.prepare('SELECT expiresAt FROM session WHERE id=?').get(browsers[0].id).expiresAt
				) <
					Date.now() + 6 * 86400_000
			);
		} finally {
			expiryDb.close();
		}
		const revoked = await remoteCommand(
			owner.request,
			base,
			'integrations',
			'revokePairedBrowser',
			browsers[0].id
		);
		assert.equal(revoked.status, 200);
		assert.equal(
			(await remoteQuery(device.request, base, 'integrations', 'getIntegrations')).status,
			401
		);
		// Isolate cookie replacement from the Overview's background requests.
		// This subcase deliberately injects/ages another login; delayed renewals from
		// that page must not race the API-only redemption and revocation assertions.
		await device.close();
		device = await chromium.launchPersistentContext(join(directory, 'paired-browser'), {
			headless: true,
			serviceWorkers: 'block'
		});
		const secondGrant = (
			await remoteCommand(device.request, base, 'pairing', 'pairBrowser', {
				operation: 'start',
				name: 'Linked browser'
			})
		).value;
		await remoteCommand(owner.request, base, 'pairing', 'reviewPairing', {
			operation: 'approve',
			code: secondGrant.code,
			approve: true,
			integrationId: integration.key.id
		});
		await device.addCookies(await owner.cookies());
		const oldCookie = (await device.cookies()).find((cookie) =>
			cookie.name.endsWith('.session_token')
		);
		const ageDb = new DatabaseSync(filename);
		try {
			ageDb
				.prepare(
					'UPDATE session SET expiresAt=? WHERE id NOT IN (SELECT session_id FROM paired_browser)'
				)
				.run(Date.now() + 5 * 86400_000);
		} finally {
			ageDb.close();
		}
		const redeemed = await remoteCommand(device.request, base, 'pairing', 'pairBrowser', {
			operation: 'poll',
			token: secondGrant.token
		});
		assert.equal(redeemed.status, 200);
		const redeemedCookie = (await device.cookies()).find((cookie) =>
			cookie.name.endsWith('.session_token')
		);
		assert.notEqual(redeemedCookie.value, oldCookie.value);
		assert.equal(
			(
				await remoteCommand(
					owner.request,
					base,
					'integrations',
					'disconnectSlicer',
					integration.key.id
				)
			).status,
			200
		);
		assert.equal(
			(await device.cookies()).find((cookie) => cookie.name.endsWith('.session_token')).value,
			redeemedCookie.value
		);
		assert.equal(
			(await remoteQuery(device.request, base, 'integrations', 'getIntegrations')).status,
			401
		);
		assert.equal(
			(await fetch(`${base}/server/info`, { headers: { 'X-Api-Key': integration.token } })).status,
			401
		);
		// A pending code can be cancelled durably.
		const start = await remoteCommand(device.request, base, 'pairing', 'pairBrowser', {
			operation: 'start',
			name: 'Cancelled browser'
		});
		const grant = start.value;
		assert.equal(
			(
				await remoteCommand(device.request, base, 'pairing', 'pairBrowser', {
					operation: 'cancel',
					token: grant.token
				})
			).status,
			200
		);
		assert.equal(
			(
				await remoteCommand(owner.request, base, 'pairing', 'reviewPairing', {
					operation: 'approve',
					code: grant.code,
					approve: true
				})
			).status,
			400
		);
		assert.equal(
			(
				await remoteCommand(
					device.request,
					base,
					'pairing',
					'pairBrowser',
					{ operation: 'start', name: 'Blocked' },
					{ headers: { Origin: 'https://example.invalid' } }
				)
			).status,
			403
		);
		console.log(
			'Pairing smoke passed: two-browser approval, shared-IP polling, persistent browser restart, fixed session expiry, revocation, cancellation, origin checks, 320px layout.'
		);
	} finally {
		await device.close();
		await approver.close();
	}
}
