import type { Page } from '@playwright/test';
import { capture, enrollOperator, expect, test } from './fixtures/test.ts';

const motionCommand = '**/_app/remote/*/submitAction';
const printerStream = '**/_app/remote/*/getPrinter';
const receiptCheck = '**/_app/remote/*/reconcilePrinterAction';

async function prepareIdleSimulator(page: Page) {
	const print = page.getByRole('region', { name: 'Print status' });
	await print.getByRole('button', { name: 'Stop print', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Stop print', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Print stopped', exact: true })).toBeVisible();
}

test('a lost jog reply stays in view and reconnecting reconciles without replay', async ({
	owner: page
}) => {
	await prepareIdleSimulator(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	// Cut only the browser's printer stream after the jog is dispatched. Leave the simulator online.
	await page.addInitScript(() => {
		let stream = new AbortController();
		window.addEventListener('disconnect-printer-stream', () => stream.abort());
		window.addEventListener('reconnect-printer-stream', () => (stream = new AbortController()));
		const fetch = window.fetch.bind(window);
		window.fetch = (input, init) => {
			if (typeof input !== 'string' || !input.endsWith('/getPrinter')) return fetch(input, init);
			const signal = init?.signal ? AbortSignal.any([stream.signal, init.signal]) : stream.signal;
			return fetch(input, { ...init, signal });
		};
	});
	await Promise.all([page.waitForResponse(printerStream), page.goto('/controls')]);
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	await expect(jog).toBeEnabled();
	await expect(page.getByText('110.00', { exact: false }).first()).toBeVisible();
	let submissions = 0;
	await page.route(motionCommand, async (route) => {
		submissions++;
		if (submissions === 1) {
			await page.evaluate(() => window.dispatchEvent(new Event('disconnect-printer-stream')));
			await route.fetch({ maxRetries: 0 });
			await route.abort();
		} else await route.continue();
	});
	await jog.click();
	// An independent, authenticated read observes the simulator, bypassing the browser's stale stream.
	await expect.poll(async () => (await page.request.get('/controls')).text()).toContain('111.00');
	await expect(page.getByText('The command may have run.', { exact: false })).toBeInViewport();
	await expect(jog).toBeDisabled();
	await capture(page, 'lost-response');

	await page.evaluate(() => window.dispatchEvent(new Event('reconnect-printer-stream')));
	await expect(page.getByText('111.00', { exact: false }).first()).toBeVisible();
	await expect(
		page.getByText('Check the reported position before another move.', { exact: true })
	).toBeVisible();
	await expect(jog).toBeEnabled();
	expect(submissions).toBe(1);

	await jog.click();
	await expect(page.getByText('112.00', { exact: false }).first()).toBeVisible();
	expect(submissions).toBe(2);
});

test('an undelivered jog survives reload and an explicit receipt check closes its ID', async ({
	owner: page
}) => {
	await prepareIdleSimulator(page);
	await page.setViewportSize({ width: 320, height: 800 });
	await page.goto('/controls');
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	let submissions = 0;
	await page.route(motionCommand, async (route) => {
		submissions++;
		await route.abort();
	});
	await jog.click();
	const check = page.getByRole('button', { name: 'Check movement status' });
	await expect(check).toBeEnabled();
	await capture(page, 'unconfirmed-jog');
	await expect(page.getByText(/The command may have run/)).toBeInViewport({ ratio: 1 });
	await page.reload();
	await expect(jog).toBeDisabled();
	await expect(check).toBeEnabled();
	let checks = 0;
	await page.route(receiptCheck, async (route) => {
		checks++;
		await route.continue();
	});
	await check.click();
	await expect(page.getByText(/The command was never accepted/)).toBeVisible();
	await expect(jog).toBeEnabled();
	await expect(page.getByText('111.00', { exact: false })).toHaveCount(0);
	expect(submissions).toBe(1);
	expect(checks).toBe(1);
});

test('a stale Controls tab rejects a jog after the signed-in account changes', async ({
	owner: page,
	browser,
	installation,
	context
}) => {
	await prepareIdleSimulator(page);
	const operatorCookies = await enrollOperator(page, browser, installation.origin);

	await page.goto('/controls');
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	const xPosition = page.locator('.position-strip > div').filter({
		has: page.getByText('X', { exact: true })
	});
	await expect(jog).toBeEnabled();
	await expect(xPosition).toContainText('110.00');
	const originalCookies = await context.cookies(installation.origin);
	await context.clearCookies();
	await context.addCookies(operatorCookies);

	// Read the original tab's journal while its request is in flight.
	const receiptId = Promise.withResolvers<string>();
	await page.route(motionCommand, async (route) => {
		const id = await page.evaluate(() => {
			const key = Object.keys(sessionStorage).find((key) =>
				key.startsWith('perilune:motion-action:')
			);
			return key ? JSON.parse(sessionStorage.getItem(key)!).id : '';
		});
		receiptId.resolve(id);
		await route.continue();
	});
	await Promise.all([page.waitForResponse(motionCommand), jog.click()]);
	const id = await receiptId.promise;
	expect(id).toMatch(/^[a-f0-9-]{36}$/i);
	expect((await page.request.get(`/actions/${id}`)).status()).toBe(404);
	await expect(page.getByText('The signed-in account changed.', { exact: false })).toBeVisible();
	await expect(jog).toBeEnabled();
	await expect(page.getByRole('button', { name: 'Check movement status' })).toHaveCount(0);
	expect(
		await page.evaluate(() =>
			Object.keys(sessionStorage).filter((key) => key.startsWith('perilune:motion-action:'))
		)
	).toEqual([]);
	await context.clearCookies();
	await context.addCookies(originalCookies);
	expect((await page.request.get(`/actions/${id}`)).status()).toBe(404);
	await page.reload();
	await expect(jog).toBeEnabled();
	await expect(xPosition).toContainText('110.00');
});

test('a dropped Home All stays locked across reload until the original request is checked', async ({
	owner: page,
	browser,
	installation,
	context
}) => {
	await prepareIdleSimulator(page);
	const operatorCookies = await enrollOperator(page, browser, installation.origin);
	await page.goto('/controls');
	const release = page.getByRole('button', { name: 'Disengage motors', exact: true });
	await release.click();
	await page
		.getByRole('dialog')
		.getByRole('button', { name: 'Disengage motors', exact: true })
		.click();
	const home = page.getByRole('button', { name: 'Home All', exact: true });
	await expect(home).toBeEnabled();
	let submitted = 0;
	const drop = async (route: import('@playwright/test').Route) => {
		submitted++;
		await route.abort();
	};
	await page.route(motionCommand, drop);
	await page.route('**/submitActionForm', drop);
	await home.click();
	const check = page.getByRole('button', { name: 'Check movement status' });
	await expect(check).toBeEnabled();
	await expect(release).toBeDisabled();
	await page.reload();
	await expect(home).toBeDisabled();
	await expect(release).toBeDisabled();
	await check.click();
	await expect(page.getByText('The command was never accepted.', { exact: false })).toBeVisible();
	await expect(home).toBeEnabled();
	expect(submitted).toBe(1);

	// The server-rendered form rejects a stale account and still works after a reload.
	const native = await browser.newPage({
		baseURL: installation.origin,
		javaScriptEnabled: false,
		storageState: await context.storageState()
	});
	try {
		await native.goto('/controls');
		const nativeHome = native.getByRole('button', { name: 'Home All', exact: true });
		await expect(nativeHome).toBeEnabled();
		const nativeContext = native.context();
		await nativeContext.clearCookies();
		await nativeContext.addCookies(operatorCookies);
		const [rejection] = await Promise.all([
			native.waitForResponse((response) => response.request().method() === 'POST'),
			nativeHome.click()
		]);
		expect(rejection.status()).toBe(403);
		await expect(
			native.getByText('The signed-in account changed.', { exact: false })
		).toBeVisible();

		await native.goto('/controls');
		await expect(nativeHome).toBeEnabled();
		await nativeHome.click();
		await expect(native).toHaveURL(/\/actions\/[a-f0-9-]+$/);
		await expect(home).toBeDisabled();
		await expect(page.getByText('All axes are already homed.', { exact: false })).toBeVisible();
	} finally {
		await native.close();
	}
});
