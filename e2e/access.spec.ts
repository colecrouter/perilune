import type { Browser, Page } from '@playwright/test';
import { test, expect, capture, enroll } from './fixtures/test.ts';

// Another tab paused the print first. The stale request keeps a failed receipt.
async function failCommand(page: Page, browser: Browser) {
	const stale = await browser.newPage({
		baseURL: new URL(page.url()).origin,
		javaScriptEnabled: false,
		storageState: await page.context().storageState()
	});
	try {
		await stale.goto('/');
		await page.goto('/');
		await page.getByRole('button', { name: 'Pause print', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Resume print', exact: true })).toBeEnabled();
		await stale.getByRole('button', { name: 'Pause print', exact: true }).click();
		await expect(stale).toHaveURL(/\/actions\/[a-f0-9-]+$/);
	} finally {
		await stale.close();
	}
	const notice = page.getByRole('alert', { name: 'Action failed' });
	await expect(notice).toContainText('Pause print failed');
	return (await notice.getByRole('link', { name: 'Review action' }).getAttribute('href'))!;
}

for (const width of [1440, 390, 320]) {
	test.describe(`Access at ${width}px`, () => {
		test.use({ viewport: { width, height: width === 1440 ? 1000 : 800 } });
		test('a viewer follows the printer without seeing private activity', async ({
			owner,
			browser,
			installation
		}) => {
			const receipt = await failCommand(owner, browser);
			const cookies = await enroll(owner, browser, installation.origin, 'viewer');
			const context = await browser.newContext({
				baseURL: installation.origin,
				viewport: owner.viewportSize()
			});
			await context.addCookies(cookies);
			const viewer = await context.newPage();
			try {
				await viewer.goto('/');
				await expect(viewer.getByText('orbital-bracket.gcode', { exact: true })).toBeVisible();
				await expect(viewer.getByRole('alert', { name: 'Action failed' })).toHaveCount(0);
				await expect(viewer.getByRole('link', { name: 'Printer messages' })).toHaveCount(0);
				expect(await viewer.content()).not.toContain(receipt);
				await capture(viewer, 'viewer-overview');
				await capture(viewer, 'viewer-overview-page', true);
				if (width < 700) {
					await viewer.getByRole('button', { name: 'More navigation' }).click();
					await expect(viewer.getByRole('menu')).toBeVisible();
					await capture(viewer, 'viewer-menu');
				}
				for (const name of ['Activity', 'Console', 'Configuration'])
					for (const role of ['link', 'menuitem'] as const)
						await expect(viewer.getByRole(role, { name, exact: true })).toHaveCount(0);
				for (const [path, heading] of [
					['/configuration', 'Owner access required'],
					['/console', 'Operator access required'],
					['/filament', 'Operator access required'],
					['/activity', 'Operator access required'],
					['/recovery', 'Operator access required']
				] as const) {
					const response = await viewer.goto(path);
					expect(response?.status(), path).toBe(403);
					await expect(
						viewer.getByRole('heading', { name: heading, exact: true })
					).toBeInViewport();
					expect(await viewer.content()).not.toContain(receipt);
					await capture(viewer, `denied-${path.slice(1)}`);
				}
				await viewer.getByRole('link', { name: 'Return to overview' }).click();
				await expect(viewer.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
			} finally {
				await context.close();
			}
		});

		test('failure notices are ready on Activity and Recovery before live updates', async ({
			owner: page,
			browser
		}) => {
			const receipt = await failCommand(page, browser);
			const notice = page.getByRole('alert', { name: 'Action failed' });
			// Without the live query, only the page data can supply the notice.
			await page.route('**/_app/remote/**/getPrinter*', (route) => route.abort());
			for (const [path, heading] of [
				['/activity', 'Printer activity'],
				['/recovery', 'Print recovery is resolved']
			] as const) {
				const response = await page.goto(path);
				expect(await response?.text()).toContain(receipt);
				await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
				await expect(notice).toContainText('Pause print failed');
				await capture(page, `notice-${path.slice(1)}`);
				await capture(page, `notice-${path.slice(1)}-page`, true);
			}
			await page.goto('/');
			if (width < 700) await page.getByRole('button', { name: 'More navigation' }).click();
			await page
				.getByRole(width < 700 ? 'menuitem' : 'link', { name: 'Activity', exact: true })
				.click();
			await expect(page.getByRole('heading', { name: 'Printer activity' })).toBeVisible();
			await expect(notice).toContainText('Pause print failed');
		});

		test('forms work without JavaScript and explain a rejection', async ({
			owner,
			browser,
			installation,
			context
		}) => {
			const operator = await enroll(owner, browser, installation.origin, 'operator');
			const native = await browser.newPage({
				baseURL: installation.origin,
				javaScriptEnabled: false,
				viewport: owner.viewportSize(),
				storageState: await context.storageState()
			});
			try {
				await native.goto('/');
				await native.getByRole('button', { name: 'Stop print', exact: true }).click();
				const confirm = native.getByRole('checkbox', { name: 'Stop the displayed print' });
				await expect(confirm).toBeVisible();
				await capture(native, 'native-stop');
				await confirm.check();
				await native.context().clearCookies();
				await native.context().addCookies(operator);
				const [rejection] = await Promise.all([
					native.waitForResponse((response) => response.request().method() === 'POST'),
					native.getByRole('button', { name: 'Stop print', exact: true }).click()
				]);
				expect(rejection.status()).toBe(403);
				await expect(
					native.getByRole('heading', { name: 'Action not submitted', exact: true })
				).toBeInViewport();
				await expect(native.getByText(/The signed-in account changed/)).toBeVisible();
				await capture(native, 'native-rejected');

				await native.goto('/');
				await native.getByRole('button', { name: 'Pause print', exact: true }).click();
				await expect(native).toHaveURL(/\/actions\/[a-f0-9-]+$/);
				await capture(native, 'native-receipt');
			} finally {
				await native.close();
			}
		});
	});
}
