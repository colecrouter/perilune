import { previousSource } from '../stories/fixtures/klipper.ts';
import { test, expect, capture } from './fixtures/test.ts';
import { download, openConfiguration, rawEditor, reviewDraft } from './configuration.ts';

test.use({ connection: 'read-only' });

test('read-only configuration can be reviewed and exported without leaking into Overview', async ({
	owner: page,
	printer
}) => {
	await openConfiguration(page);
	const editor = await rawEditor(page);
	expect(await download(page, 'Export draft', 'printer.cfg')).toBe(previousSource);
	const proposal = previousSource.replace('200', '180');
	await editor.fill(proposal);
	await reviewDraft(page);
	await expect(page.getByRole('button', { name: 'Apply and restart Klipper' })).toHaveCount(0);
	expect(await download(page, 'Export reviewed draft', 'printer.cfg')).toBe(proposal);
	const dashboard = await page.context().newPage();
	await dashboard.goto('/');
	await expect(dashboard.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	expect(await dashboard.content()).not.toContain('fixture-private-config');
	expect(printer.source).toBe(previousSource);
	printer.assertTraffic();
});

test('calibration proposal and independent edits export together and clear on reload', async ({
	owner: page,
	printer
}) => {
	await page.goto('/calibration/extrusion');
	await page.getByRole('spinbutton', { name: 'Current rotation distance (mm)' }).fill('7.5');
	await page.getByRole('spinbutton', { name: 'Remaining after 50 mm (mm)' }).fill('22');
	await page.getByRole('button', { name: 'Calculate proposal', exact: true }).click();
	await page.getByRole('button', { name: 'Review in configuration' }).click();
	const proposal = page.getByRole('heading', { name: 'Review extrusion distance' });
	await expect(proposal).toBeVisible();
	const velocity = page.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
	await velocity.fill('180');
	await page.getByRole('checkbox', { name: /repeated the measurement/ }).check();
	const stage = page.getByRole('button', { name: 'Add to this draft' });
	await expect(stage).toBeDisabled();
	await page.getByRole('button', { name: 'Find effective setting' }).click();
	await expect(page.getByText('Effective setting:', { exact: false })).toBeVisible();
	await stage.click();
	await expect(
		page.getByRole('spinbutton', { name: 'Extruder rotation distance', exact: true })
	).toHaveValue('7.200');
	await expect(velocity).toHaveValue('180');
	await capture(page, 'calibration-config-desktop', true);
	await reviewDraft(page);
	const text = await download(page, 'Export reviewed draft', 'printer.cfg');
	expect(text).toContain('rotation_distance: 7.200 # keep');
	expect(text).toContain('max_velocity: 180');
	expect(text).toContain('gear_ratio: 50:10');
	await page.keyboard.press('Escape');
	await page.setViewportSize({ width: 320, height: 800 });
	await capture(page, 'calibration-config-mobile', true);
	page.once('dialog', (dialog) => dialog.accept());
	await page.reload();
	await expect(page.getByRole('heading', { name: 'printer.cfg', exact: true })).toBeVisible();
	await expect(proposal).toHaveCount(0);
	expect(await download(page, 'Export draft', 'printer.cfg')).toBe(previousSource);
	expect(printer.source).toBe(previousSource);
	printer.assertTraffic();
});
