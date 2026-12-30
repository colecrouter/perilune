import type { Page } from '@playwright/test';
import { capture, expect, test } from './fixtures/test.ts';

async function stopKeepingNozzleWarm(page: Page) {
	await page.goto('/calibration/mesh');
	await page.getByRole('button', { name: 'New calibration…', exact: true }).click();
	await page.getByRole('button', { name: 'Stop current simulation…', exact: true }).click();
	await page.getByRole('checkbox', { name: /Cool.*nozzle/i }).uncheck();
	const dialog = page.getByRole('dialog').filter({ hasText: 'Stop this print?' });
	await dialog.getByRole('button', { name: 'Stop print', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });
}

test('feeds filament from Controls after stopping a job', async ({ owner: page }) => {
	await page.goto('/controls');
	await expect(page).toHaveTitle('Printer controls · Perilune');
	for (const width of [1440, 390, 320]) {
		await page.setViewportSize({ width, height: width === 1440 ? 1000 : 800 });
		await capture(page, 'controls-first-view');
		await capture(page, 'controls-full-page', true);
	}

	const feed = page.getByRole('button', { name: 'Feed 5 mm', exact: true });
	await expect(feed).toBeDisabled();
	await expect(page.getByText('Finish or stop the current job first.')).toBeVisible();
	await stopKeepingNozzleWarm(page);

	await page.goto('/controls');
	const confirmation = page.getByRole('checkbox', { name: /Filament is loaded/ });
	await expect(feed).toBeDisabled();
	await confirmation.check();
	await expect(feed).toBeEnabled();
	await feed.click();
	await expect(feed).toBeDisabled();
	await expect(page.getByText(/Filament move receipt: completed/)).toBeVisible({ timeout: 20_000 });
	await expect(confirmation).not.toBeChecked();
	await confirmation.check();
	await expect(feed).toBeEnabled({ timeout: 20_000 });
});

test('an unconfirmed filament move survives reload and can be checked without replay', async ({
	owner: page
}) => {
	await stopKeepingNozzleWarm(page);
	await page.goto('/controls');
	const feed = page.getByRole('button', { name: 'Feed 5 mm', exact: true });
	const check = page.getByRole('button', { name: 'Check receipt', exact: true });
	let submissions = 0;
	await page.route('**/_app/remote/*/submitAction', async (route) => {
		submissions++;
		await route.abort();
	});
	await page.getByRole('checkbox', { name: /Filament is loaded/ }).check();
	await feed.click();
	await expect(check).toBeEnabled();
	await page.reload();
	await expect(feed).toBeDisabled();
	await check.click();
	await expect(page.getByText(/The command was never accepted/)).toBeVisible();
	await page.getByRole('checkbox', { name: /Filament is loaded/ }).check();
	await expect(feed).toBeEnabled();
	expect(submissions).toBe(1);
});
