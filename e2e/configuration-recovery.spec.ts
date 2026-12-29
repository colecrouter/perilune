import type { Page } from '@playwright/test';
import {
	previousSource,
	invalidSource,
	startupDiagnostic,
	repairedSource
} from '../stories/fixtures/klipper.ts';
import { test, expect, capture, expectContentsFit, register } from './fixtures/test.ts';
import { download, openConfiguration, rawEditor, reviewDraft } from './configuration.ts';

test.use({ connection: 'configuration' });
const uploadAndRestart = ['POST /server/files/upload', 'POST /printer/restart'];

async function applyInvalidChange(page: Page) {
	await openConfiguration(page);
	await (await rawEditor(page)).fill(invalidSource);
	await reviewDraft(page);
	const apply = page.getByRole('button', { name: 'Apply and restart Klipper' });
	await expect(apply).toBeDisabled();
	await page.getByRole('checkbox', { name: /Restart Klipper after saving/ }).check();
	await apply.click();
}

for (const width of [1280, 390, 320]) {
	test.describe(`Recovery at ${width}px`, () => {
		test.use({ viewport: { width, height: width === 1280 ? 900 : 800 } });
		test('recover a failed Klipper startup from Overview', async ({ owner: page, printer }) => {
			printer.holdStartup = true;
			await applyInvalidChange(page);
			const panel = page.getByRole('region', { name: 'Configuration recovery' });
			const restarting = panel.getByRole('heading', { name: 'Restarting Klipper' });
			const failed = panel.getByRole('heading', { name: 'Klipper couldn’t start' });
			const restore = panel.getByRole('button', { name: 'Revert changes and restart' });

			await expect(restarting).toBeInViewport();
			await expect(panel).toBeFocused();
			await expect(restore).toHaveCount(0);
			await capture(page, 'restart');
			printer.holdStartup = false;
			await expect(failed).toBeInViewport();
			await expect(
				panel.getByText(startupDiagnostic.split('\n')[0], { exact: true })
			).toBeVisible();
			await expect(restore).toBeDisabled();
			await expect(page.getByText('Unsaved draft', { exact: true })).toHaveCount(0);
			await capture(page, 'failure');
			await capture(page, 'failure-page', true);
			if (width === 1280)
				await panel.screenshot({
					path: test.info().outputPath('recovery-panel.png'),
					animations: 'disabled'
				});
			expect(printer.uploads).toEqual([invalidSource]);
			expect(printer.restarts).toBe(1);

			await page.reload();
			await expect(failed).toBeVisible();
			await panel.getByText('Full Klipper diagnostic', { exact: true }).click();
			const diagnostic = panel.getByLabel('Klipper startup diagnostic');
			await expect(diagnostic).toBeVisible();
			expect(await diagnostic.textContent()).toBe(startupDiagnostic);
			expect(await diagnostic.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
			await capture(page, 'diagnostic', true);
			await panel.getByText('Saved files & recovery', { exact: true }).click();
			expect(await download(page, 'Export previous file', 'configuration-before.cfg')).toBe(
				previousSource
			);
			expect(await download(page, 'Export reviewed file', 'configuration-after.cfg')).toBe(
				invalidSource
			);

			await panel.getByRole('link', { name: 'Open printer.cfg in the editor' }).click();
			await expect(page).toHaveURL(/\/configuration\?file=printer\.cfg#configuration-editor$/);
			await expect(page.locator('#configuration-editor')).toBeFocused();
			await expect(
				page.getByRole('heading', { name: 'printer.cfg', exact: true })
			).toBeInViewport();
			await capture(page, 'editor');
			expect(await download(page, 'Export draft', 'printer.cfg')).toBe(invalidSource);
			await rawEditor(page);
			await expect(page.getByText('Editor checks · 0 findings', { exact: true })).toBeVisible();
			const report = page.getByRole('link', { name: 'Review startup error' });
			await report.scrollIntoViewIfNeeded();
			await capture(page, 'editor-checks');
			await report.click();
			await expect(failed).toBeInViewport();

			await page.goto('/');
			const entry = panel.getByRole('link', { name: 'Open configuration recovery →' });
			await expect(entry).toBeInViewport();
			await capture(page, 'overview');
			await capture(page, 'overview-page', true);
			const readings = page
				.getByRole('region', { name: 'Printer summary' })
				.getByRole('link', { name: /Nozzle|Bed/ });
			await expect(readings).toHaveCount(2);
			await expectContentsFit(readings);
			await entry.click();
			await expect(page).toHaveURL(/\/configuration#configuration-recovery$/);
			await expect(failed).toBeInViewport();
			await expect(restore).toBeDisabled();
			const confirm = panel.getByRole('checkbox', {
				name: /Restore the snapshot and restart Klipper/
			});
			await expect(confirm).toBeInViewport();
			await capture(page, 'restore');
			await capture(page, 'restore-page', true);
			await confirm.check();
			expect(printer.restarts).toBe(1);
			await restore.click();
			await expect(panel.getByRole('heading', { name: 'Configuration restored' })).toBeInViewport({
				ratio: 1
			});
			await capture(page, 'restored');
			await panel.getByText('Saved files & recovery', { exact: true }).click();
			expect(await download(page, 'Export pre-restore file', 'configuration-pre-restore.cfg')).toBe(
				invalidSource
			);
			expect(await download(page, 'Export restored file', 'configuration-restored.cfg')).toBe(
				previousSource
			);
			await expect.poll(() => download(page, 'Export draft', 'printer.cfg')).toBe(previousSource);
			await panel.getByRole('link', { name: 'Back to Overview' }).click();
			await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
			await expect(panel).toHaveCount(0);
			expect(printer.source).toBe(previousSource);
			expect(printer.uploads).toEqual([invalidSource, previousSource]);
			expect(printer.restarts).toBe(2);
			printer.assertTraffic([...uploadAndRestart, ...uploadAndRestart]);
		});
	});
}

test('a lost restart response can be checked without replaying the operation', async ({
	owner: page,
	printer
}) => {
	printer.loseRestartResponse = true;
	await applyInvalidChange(page);
	const panel = page.getByRole('region', { name: 'Configuration recovery' });
	const unknown = panel.getByRole('heading', { name: 'Configuration outcome unknown' });
	await expect(unknown).toBeVisible();
	await page.reload();
	await expect(unknown).toBeVisible();
	await expect(panel.getByRole('button', { name: 'Revert changes and restart' })).toHaveCount(0);
	await expect(panel.getByText(/^fetch failed$/i)).toBeHidden();
	await expect(
		panel.getByText('Check the printer and saved file before trying again.', { exact: true })
	).toBeVisible();
	await expect(
		panel.getByRole('button', { name: 'Check printer and saved settings' })
	).toBeInViewport();
	await capture(page, 'unknown');
	await panel.getByRole('button', { name: 'Check printer and saved settings' }).click();
	await expect(panel.getByRole('heading', { name: 'Klipper couldn’t start' })).toBeVisible();
	await expect(panel.getByRole('button', { name: 'Revert changes and restart' })).toBeDisabled();
	expect(printer.uploads).toEqual([invalidSource]);
	expect(printer.restarts).toBe(1);
	printer.assertTraffic(uploadAndRestart);
});

test('an operator sees neither an owner recovery prompt nor the rejected configuration', async ({
	owner,
	browser,
	installation,
	printer
}) => {
	await owner.goto('/account');
	await owner.getByRole('combobox', { name: 'Access' }).selectOption('operator');
	await owner.getByRole('button', { name: 'Create invitation' }).click();
	const invite = await owner.getByLabel(/Single-use link/).inputValue();
	await applyInvalidChange(owner);
	await expect(owner.getByRole('heading', { name: 'Klipper couldn’t start' })).toBeVisible();

	const operator = await browser.newPage({ baseURL: installation.origin });
	try {
		await operator.goto(invite);
		await expect(
			operator.getByRole('status').filter({ hasText: 'You are joining as operator.' })
		).toBeVisible();
		await register(operator, 'operator');
		await expect(operator.getByRole('link', { name: 'Open configuration recovery →' })).toHaveCount(
			0
		);
		const denied = await operator.goto('/configuration#configuration-recovery');
		expect(denied?.status()).toBe(403);
		await expect(operator.getByRole('heading', { name: 'Owner access required' })).toBeVisible();
		await expect(operator.getByRole('region', { name: 'Configuration recovery' })).toHaveCount(0);
		expect(await operator.content()).not.toContain('fixture-private-config');
		expect(await operator.content()).not.toContain('orbital_bracket_');
	} finally {
		await operator.close();
	}
	printer.assertTraffic(uploadAndRestart);
});

test('checking an uncertain restart leaves intervening external edits untouched', async ({
	owner: page,
	printer
}) => {
	printer.loseRestartResponse = true;
	await applyInvalidChange(page);
	const panel = page.getByRole('region', { name: 'Configuration recovery' });
	await expect(panel.getByRole('heading', { name: 'Configuration outcome unknown' })).toBeVisible();
	const changed = repairedSource;
	printer.source = changed;
	await panel.getByRole('button', { name: 'Check printer and saved settings' }).click();
	await expect(panel.getByText(/saved file differs from both snapshots/i)).toBeVisible();
	await expect(panel.getByRole('button', { name: 'Revert changes and restart' })).toHaveCount(0);
	await capture(page, 'external-edit');
	expect(printer.source).toBe(changed);
	expect(printer.uploads).toEqual([invalidSource]);
	expect(printer.restarts).toBe(1);
	printer.assertTraffic(uploadAndRestart);
});

test('an owner can finish an external repair without overwriting or replaying anything', async ({
	owner: page,
	printer
}) => {
	await page.setViewportSize({ width: 320, height: 800 });
	printer.loseRestartResponse = true;
	await applyInvalidChange(page);
	const panel = page.getByRole('region', { name: 'Configuration recovery' });
	await expect(panel.getByRole('heading', { name: 'Configuration outcome unknown' })).toBeVisible();
	printer.repairExternally(repairedSource);
	const check = panel.getByRole('button', { name: 'Check printer and saved settings' });
	await check.click();
	const review = panel.getByRole('button', { name: 'Review current file' });
	const confirm = panel.getByRole('checkbox', { name: /I reviewed this file/ });
	const finish = panel.getByRole('button', { name: 'Finish recovery' });
	const saved = panel.getByRole('region', { name: 'Current saved file' });
	await expect(review).toBeInViewport();
	await review.click();
	await expect(saved).toHaveText(repairedSource);
	await expect(finish).toBeDisabled();
	await confirm.check();
	printer.source += '# A second independent change\n';
	await finish.click();
	await expect(panel.getByRole('alert')).toContainText('saved file changed');
	await expect(review).toBeVisible();
	await review.click();
	await expect(saved).toHaveText(printer.source);
	await expect(confirm).not.toBeChecked();
	await expect(finish).toBeInViewport({ ratio: 1 });
	await capture(page, 'external-review');
	await confirm.check();
	await finish.click();
	const reviewed = panel.getByRole('heading', { name: 'External repair reviewed' });
	await expect(reviewed).toBeInViewport();
	await page.reload();
	await expect(reviewed).toBeVisible();
	await expect(panel.getByText(/original restart remains unverified/)).toBeVisible();
	await panel.getByText('Saved files & recovery', { exact: true }).click();
	expect(await download(page, 'Export previous file', 'configuration-before.cfg')).toBe(
		previousSource
	);
	expect(await download(page, 'Export reviewed file', 'configuration-after.cfg')).toBe(
		invalidSource
	);
	await expect(panel.getByRole('button', { name: /and restart/ })).toHaveCount(0);
	await panel.getByRole('link', { name: 'Back to Overview' }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	await expect(page.getByText('Checking configuration', { exact: true })).toHaveCount(0);
	await expect(page.getByRole('link', { name: /Open configuration recovery/ })).toHaveCount(0);
	expect(printer.source).toBe(repairedSource + '# A second independent change\n');
	expect(printer.uploads).toEqual([invalidSource]);
	expect(printer.restarts).toBe(1);
	printer.assertTraffic(uploadAndRestart);
});

test('a newly reviewed repair can match a different snapshot than the first check', async ({
	owner: page,
	printer
}) => {
	printer.loseRestartResponse = true;
	await applyInvalidChange(page);
	const panel = page.getByRole('region', { name: 'Configuration recovery' });
	await expect(panel.getByRole('heading', { name: 'Configuration outcome unknown' })).toBeVisible();
	printer.repairExternally(repairedSource);
	await panel.getByRole('button', { name: 'Check printer and saved settings' }).click();
	const review = panel.getByRole('button', { name: 'Review current file' });
	const confirm = panel.getByRole('checkbox', { name: /I reviewed this file/ });
	const finish = panel.getByRole('button', { name: 'Finish recovery' });
	await review.click();
	await confirm.check();
	printer.repairExternally(previousSource);
	await finish.click();
	await expect(panel.getByRole('alert')).toContainText('saved file changed');
	await review.click();
	await expect(panel.getByRole('region', { name: 'Current saved file' })).toHaveText(
		previousSource
	);
	await expect(confirm).not.toBeChecked();
	await confirm.check();
	await finish.click();
	await expect(panel.getByRole('heading', { name: 'External repair reviewed' })).toBeVisible();
	expect(printer.source).toBe(previousSource);
	printer.assertTraffic(uploadAndRestart);
});

test('reviewing a previous snapshot restored outside Perilune clears the recovery notice', async ({
	owner: page,
	printer
}) => {
	printer.loseRestartResponse = true;
	await applyInvalidChange(page);
	const panel = page.getByRole('region', { name: 'Configuration recovery' });
	await expect(panel.getByRole('heading', { name: 'Configuration outcome unknown' })).toBeVisible();
	printer.repairExternally(previousSource);
	await panel.getByRole('button', { name: 'Check printer and saved settings' }).click();
	await expect(panel.getByText(/The previous file is saved/)).toBeVisible();
	await panel.getByRole('button', { name: 'Review current file' }).click();
	await expect(panel.getByRole('region', { name: 'Current saved file' })).toHaveText(
		previousSource
	);
	await panel.getByRole('checkbox', { name: /I reviewed this file/ }).check();
	await panel.getByRole('button', { name: 'Finish recovery' }).click();
	await expect(panel.getByRole('heading', { name: 'External repair reviewed' })).toBeVisible();
	// The repaired file differs from the unsaved browser buffer. Preserve and
	// verify that draft before explicitly agreeing to leave it behind.
	expect(await download(page, 'Export draft', 'printer.cfg')).toBe(invalidSource);
	let leavePrompt = '';
	page.once('dialog', async (dialog) => {
		leavePrompt = dialog.message();
		await dialog.accept();
	});
	await panel.getByRole('link', { name: 'Back to Overview' }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	expect(leavePrompt).toContain('unsaved drafts');
	await expect(page.getByRole('link', { name: /Open configuration recovery/ })).toHaveCount(0);
	expect(printer.source).toBe(previousSource);
	printer.assertTraffic(uploadAndRestart);
});
