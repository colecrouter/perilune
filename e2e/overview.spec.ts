import { test, expect, capture, enrollOperator, expectContentsFit } from './fixtures/test.ts';

for (const width of [1440, 390, 320]) {
	test.describe(`Overview at ${width}px`, () => {
		test.use({ viewport: { width, height: width === 1440 ? 1000 : 800 } });
		test('pause an active simulator print and resume after reconnection', async ({
			owner: page
		}) => {
			await expect(page).toHaveTitle('Overview · Perilune');
			const status = page.getByRole('region', { name: 'Print status' });
			const pause = status.getByRole('button', { name: 'Pause print' });
			const resume = status.getByRole('button', { name: 'Resume print' });
			const summary = page.getByRole('region', { name: 'Printer summary' });
			const nozzle = summary.getByRole('link', { name: /Nozzle/ });
			const bed = summary.getByRole('link', { name: /Bed/ });
			const layer = summary.getByRole('link', { name: /Layer/ });
			const height = summary.getByRole('link', { name: /Z position/ });
			await expect(pause).toBeEnabled();
			await expect(pause).toBeInViewport();
			await expect(status.getByText('Printing', { exact: true })).toBeVisible();
			await expect(page.getByRole('progressbar', { name: 'Print progress' })).toHaveCount(1);
			await expect(page.getByText('orbital-bracket.gcode', { exact: true })).toHaveCount(1);
			await expect(nozzle).toContainText('210°C');
			await expect(bed).toContainText('60°C');
			await expect(layer).toContainText(/\d+ \/ 200/);
			await expect(height).toContainText('20.00 mm');
			await capture(page, 'printing');
			await expectContentsFit(summary.getByRole('link'));
			await pause.click();
			await expect(resume).toBeEnabled();
			await expect(resume).toBeInViewport();
			await expect(status.getByText('Print paused', { exact: true })).toBeVisible();
			await expect(status).toContainText('Check the printer and messages before resuming.');
			await expect(status).not.toContainText('min remaining');
			await expect(status.getByRole('link', { name: /receipt/i })).toHaveCount(0);
			await capture(page, 'paused');

			await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
			await expect(resume).toBeDisabled();
			await expect(status.getByText('Last known print', { exact: true })).toBeVisible();
			await expect(
				status.getByRole('progressbar', { name: 'Last known print progress' })
			).toBeVisible();
			await expect(status).toContainText('Last known progress is retained.');
			await expect(status).not.toContainText('min remaining');
			for (const link of [nozzle, bed, layer, height])
				await expect(link).toContainText('Last known');
			await capture(page, 'disconnected');
			await expectContentsFit(summary.getByRole('link'));
			if (width < 500) {
				await summary.scrollIntoViewIfNeeded();
				await capture(page, 'disconnected-summary');
			}
			await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
			await expect(resume).toBeEnabled();
			await expect(summary).not.toContainText('Last known');
			await resume.click();
			await expect(pause).toBeEnabled();
			await expect(status.getByText('Printing', { exact: true })).toBeVisible();
			await nozzle.click();
			await expect(page.locator('#temperature-controls')).toBeFocused();
			await expect(page.getByRole('spinbutton', { name: 'Nozzle target' })).toBeInViewport();
		});
	});
}

test.describe('Stop print at 320px', () => {
	test.use({ viewport: { width: 320, height: 800 } });
	test('review heater choices with the keyboard and keep the job running', async ({
		owner: page
	}) => {
		const status = page.getByRole('region', { name: 'Print status' });
		const stop = status.getByRole('button', { name: 'Stop print' });
		await expect(stop).toBeEnabled();
		await stop.press('Space');
		const dialog = page.getByRole('dialog', { name: 'Stop this print?' });
		await expect(dialog).toContainText('orbital-bracket.gcode');
		const nozzle = dialog.getByRole('checkbox', { name: 'Cool down nozzle' });
		const bed = dialog.getByRole('checkbox', { name: 'Cool down bed' });
		await expect(nozzle).toBeChecked();
		await expect(bed).toBeChecked();
		await nozzle.press('Space');
		await expect(nozzle).not.toBeChecked();
		await expect(bed).toBeChecked();
		const warning = dialog.getByRole('status');
		await expect(warning).toHaveText('The nozzle will stay heated after stopping.');
		await bed.press('Space');
		await expect(warning).toHaveText('The nozzle and bed will stay heated after stopping.');
		await expect(warning).toBeInViewport({ ratio: 1 });
		const dismiss = dialog.getByRole('button', { name: 'Keep printing' });
		await expect(dismiss).toBeInViewport({ ratio: 1 });
		await capture(page, 'stop-review');
		await dismiss.press('Space');
		await expect(dialog).toBeHidden();
		await expect(status.getByText('Printing', { exact: true })).toBeVisible();
		await expect(status.getByRole('button', { name: 'Pause print' })).toBeEnabled();
		await stop.press('Space');
		await expect(nozzle).toBeChecked();
		await expect(bed).toBeChecked();
		await expect(warning).toBeHidden();
		await dismiss.press('Space');
	});
});

test('a stale Overview rejects all heater changes under a replacement operator', async ({
	owner: page,
	browser,
	installation,
	context
}) => {
	const cookies = await enrollOperator(page, browser, installation.origin);
	await page.goto('/');
	const temperature = page.locator('#temperature-controls');
	const nozzle = temperature.getByRole('spinbutton', { name: 'Nozzle target' });
	const bed = temperature.getByRole('spinbutton', { name: 'Bed target' });
	await expect(nozzle).toHaveValue('210');
	await expect(bed).toHaveValue('60');
	await expect(temperature.locator('form[data-enhanced="true"]')).toHaveCount(5);
	await nozzle.fill('180');
	await bed.fill('50');
	await context.clearCookies();
	await context.addCookies(cookies);

	// A page rendered by alpha.2 before the upgrade posts to a retired page action.
	const legacyId = crypto.randomUUID();
	const legacy = await page.request.post('/actions', {
		headers: { Origin: installation.origin, Accept: 'text/html' },
		form: { id: legacyId, intent: 'temperature', heater: 'bed', target: '50' },
		maxRedirects: 0
	});
	expect(legacy.status()).toBe(405);
	expect((await page.request.get(`/actions/${legacyId}`)).status()).toBe(404);

	const forms = temperature.locator('form');
	for (const form of await forms.all()) {
		const id = await form.locator('input[name^="id/"]').inputValue();
		await form.getByRole('button').click();
		await expect(form.getByText(/The signed-in account changed/)).toBeVisible();
		expect((await page.request.get(`/actions/${id}`)).status()).toBe(404);
	}
	await expect(nozzle).toHaveValue('180');
	await expect(bed).toHaveValue('50');
	await page.reload();
	await expect(nozzle).toHaveValue('210');
	await expect(bed).toHaveValue('60');
});
