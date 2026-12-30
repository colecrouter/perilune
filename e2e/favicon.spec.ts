import { capture, captureDesktop, expect, test } from './fixtures/test.ts';

test.use({ connection: 'read-only', viewport: { width: 320, height: 800 } });

test('the favicon clears when Moonraker retains a completed job', async ({
	owner: page,
	printer
}) => {
	const favicon = page.locator('head link[rel="icon"]');
	const crescent = /favicon[^/]*\.svg$/;
	await expect(favicon).toHaveAttribute('href', crescent);

	printer.reportPrint('printing', 0.65);
	await expect(favicon).toHaveAttribute('href', /^data:image\/png/);

	printer.reportPrint('complete', 1);
	await expect(page.getByRole('heading', { name: 'Print complete', exact: true })).toBeVisible();
	await capture(page, 'complete');
	await capture(page, 'complete-page', true);
	await captureDesktop(page, 'complete');
	await expect(favicon).toHaveAttribute('href', crescent);

	await page.reload();
	await expect(page.getByRole('heading', { name: 'Print complete', exact: true })).toBeVisible();
	await expect(favicon).toHaveAttribute('href', crescent);
	printer.reportPrint('printing', 0.65);
	await expect(favicon).toHaveAttribute('href', /^data:image\/png/);
	printer.assertTraffic();
});
