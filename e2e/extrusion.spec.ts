import { download, openConfiguration, reviewDraft } from './configuration.ts';
import { capture, expect, test } from './fixtures/test.ts';

test('measures simulator extrusion and saves the reviewed rotation distance @slow', async ({
	owner: page,
	context
}) => {
	// The simulator feeds for 50 seconds and the installation and UI need time too.
	test.setTimeout(120_000);

	// Prepare through the existing job flow, retaining its already-warm nozzle.
	await page.goto('/calibration/mesh');
	await page.getByRole('button', { name: 'New calibration…', exact: true }).click();
	await page.getByRole('button', { name: 'Stop current simulation…', exact: true }).click();
	await page.getByRole('checkbox', { name: /Cool.*nozzle/i }).uncheck();
	const stopConfirmation = page.getByRole('dialog').filter({ hasText: 'Stop this print?' });
	await stopConfirmation.getByRole('button', { name: 'Stop print', exact: true }).click();
	await stopConfirmation.waitFor({ state: 'hidden' });
	await page.goto('/calibration/extrusion');
	await page.getByText('Printer idle', { exact: true }).waitFor();
	await expect(page).toHaveTitle('Filament & extrusion · Perilune');
	await capture(page, 'extrusion-first-view');
	await page.setViewportSize({ width: 320, height: 800 });
	await capture(page, 'extrusion-first-view');
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.getByRole('spinbutton', { name: 'Current rotation distance (mm)' }).fill('7.5');
	await page.getByRole('checkbox', { name: /Filament is loaded/ }).check();
	await page.getByRole('checkbox', { name: /nozzle has clearance/ }).check();
	await page.getByRole('button', { name: 'Extrude 50 mm · simulator' }).click();
	await page.getByText('Feeding the measured 50 mm · simulator', { exact: true }).waitFor();
	await expect(
		page.getByText(/Filament loading and nozzle clearance were confirmed/)
	).toBeVisible();
	await expect(page.getByRole('checkbox', { name: /Filament is loaded/ })).toHaveCount(0);
	await capture(page, 'extrusion-feeding');
	await page.goto('/jobs');
	await page.goto('/calibration/extrusion');
	const remaining = page.getByRole('spinbutton', { name: 'Remaining distance (mm)' });
	await expect(remaining).toBeVisible({ timeout: 70_000 });
	await remaining.scrollIntoViewIfNeeded();
	await capture(page, 'extrusion-measurement');
	await remaining.fill('22');
	await page.getByRole('button', { name: 'Calculate proposal', exact: true }).click();
	await page.getByRole('heading', { name: '7.200 mm rotation distance' }).waitFor();
	const proposal = await download(page, 'Export proposal', 'extrusion-proposal.cfg');
	expect(proposal).toContain('SIMULATOR EXAMPLE');
	expect(proposal).toMatch(/^rotation_distance: 7\.200$/m);

	await expect(page.getByRole('checkbox', { name: /Cool down the nozzle/ })).toBeChecked();
	await page.getByRole('button', { name: 'Finish measurement' }).click();
	await expect(
		page.getByText('Measurement finished. The proposal remains unapplied.', { exact: true })
	).toBeVisible();
	await page.reload();
	await expect(page.getByRole('heading', { name: '7.200 mm rotation distance' })).toBeVisible();
	expect(await download(page, 'Export proposal', 'extrusion-proposal.cfg')).toBe(proposal);
	await capture(page, 'extrusion-proposal', true);

	await page.setViewportSize({ width: 320, height: 800 });
	await page.reload();
	await expect(page.getByRole('heading', { name: '7.200 mm rotation distance' })).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, 0));
	await expect(page.getByRole('heading', { name: '7.200 mm rotation distance' })).toBeInViewport();
	await expect(page.getByRole('button', { name: 'Review in configuration' })).toBeInViewport();
	await expect(page.getByRole('heading', { name: 'Ready the filament' })).toHaveCount(0);
	await capture(page, 'extrusion-proposal-first-view');
	await capture(page, 'extrusion-proposal', true);

	await page.getByRole('button', { name: 'Repeat measurement' }).click();
	await expect(page.getByRole('heading', { name: 'Ready the filament' })).toBeFocused();
	await expect(page.getByText('/ 0°C', { exact: true })).toBeVisible();
	await expect(page.getByRole('checkbox', { name: /Filament is loaded/ })).not.toBeChecked();
	await expect(page.getByRole('checkbox', { name: /nozzle has clearance/ })).not.toBeChecked();
	await page.getByRole('checkbox', { name: /Filament is loaded/ }).check();
	await page.getByRole('checkbox', { name: /nozzle has clearance/ }).check();
	await page.getByRole('spinbutton', { name: 'Current rotation distance (mm)' }).fill('7.5');
	await expect(page.getByRole('button', { name: 'Extrude 50 mm · simulator' })).toBeDisabled();
	const readiness = page.getByText(/^Heat the nozzle to the filament’s printing temperature/);
	await expect(readiness).toBeVisible();
	await readiness.scrollIntoViewIfNeeded();
	await expect(readiness).toBeInViewport({ ratio: 1 });
	await capture(page, 'extrusion-repeat-readiness');

	await page.getByRole('button', { name: 'Review in configuration' }).click();
	await expect(page.getByRole('heading', { name: 'Review extrusion distance' })).toBeVisible();
	await capture(page, 'extrusion-configuration-handoff', true);
	await page.getByRole('checkbox', { name: /repeated the measurement/ }).check();
	await page.getByRole('button', { name: 'Find effective setting' }).click();
	await expect(page.getByText('Effective setting:', { exact: false })).toBeVisible();
	await page.getByRole('button', { name: 'Add to this draft' }).click();
	await reviewDraft(page);
	await capture(page, 'extrusion-save-review');
	await page.getByRole('button', { name: 'Save simulator file' }).click();
	await expect(page.getByText('Simulator file saved.', { exact: false })).toBeVisible();

	const freshPage = await context.newPage();
	await openConfiguration(freshPage);
	expect(await download(freshPage, 'Export draft', 'printer.cfg')).toMatch(
		/^rotation_distance: 7\.200$/m
	);
});
