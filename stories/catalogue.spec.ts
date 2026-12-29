import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { preview, type PreviewServer } from 'vite';
import { download } from '../e2e/configuration.js';
import { appliedSource, invalidSource, previousSource } from './fixtures/klipper.js';

const outDir = 'test-results/storybook';
const { entries } = JSON.parse(readFileSync(`${outDir}/index.json`, 'utf8')) as {
	entries: Record<string, { id: string; type: string }>;
};

const recoveryHeadings: Record<string, string> = {
	'configuration-recovery--startup-failure': 'Klipper couldn’t start',
	'configuration-recovery--startup-in-editor': 'Klipper couldn’t start',
	'configuration-recovery--long-diagnostic': 'Klipper couldn’t start',
	'configuration-recovery--restarting': 'Restarting Klipper',
	'configuration-recovery--external-repair': 'Configuration outcome unknown',
	'configuration-recovery--unknown-outcome': 'Configuration outcome unknown',
	'configuration-recovery--unavailable': 'Recovery status unavailable',
	'configuration-recovery--restored': 'Configuration restored',
	'configuration-recovery--applied': 'Configuration applied'
};
// A renamed or deleted story must not silently drop its checks from the run.
const required = [
	'dashboard--idle',
	'dashboard--printing',
	'dashboard--with-camera',
	'dashboard--paused',
	'dashboard--stop-review',
	'dashboard--blocked',
	'dashboard--reconnecting',
	'dashboard--startup-failure',
	...Object.keys(recoveryHeadings)
];
const missing = required.filter((id) => entries[id]?.type !== 'story' || entries[id].id !== id);
if (missing.length) throw Error(`Missing required Storybook stories: ${missing.join(', ')}`);

let server: PreviewServer;
test.beforeAll(async () => {
	server = await preview({
		configFile: false,
		envDir: false,
		build: { outDir },
		preview: { host: '127.0.0.1', port: 0, strictPort: true }
	});
});
test.afterAll(async () => server?.close());

for (const { id, type } of Object.values(entries)) {
	// The dedicated gallery spec checks this story in every viewport.
	if (type !== 'story' || id === 'components-layout-state-gallery--default') continue;
	test(id, async ({ page }) => {
		const base = server.resolvedUrls!.local[0]!;
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
		await page.context().routeWebSocket(/.*/, (socket) => {
			errors.push('Unexpected WebSocket from offline story: ' + socket.url());
			return socket.close();
		});
		await page.context().route('**/*', (route) => {
			const request = route.request();
			if (request.url().startsWith(base) && request.method() === 'GET') return route.continue();
			errors.push('Unexpected request from offline story: ' + request.url());
			return route.abort();
		});
		const enlarged = test.info().project.name === 'enlarged';
		if (enlarged) {
			await page.addInitScript(() => {
				document.addEventListener(
					'DOMContentLoaded',
					() => {
						document.documentElement.style.setProperty('font-size', '200%', 'important');
					},
					{ once: true }
				);
			});
		}
		await page.goto(`${base}iframe.html?id=${id}&viewMode=story`);
		const canvas = page.locator('#storybook-root');
		await expect(canvas.locator('> *:visible').first()).toBeVisible();
		if (id === 'dashboard--stop-review') {
			const dialog = page.getByRole('dialog', { name: 'Stop this print?' });
			await expect(dialog.getByRole('status')).toHaveText(
				'The bed will stay heated after stopping.'
			);
			await expect(dialog.getByRole('button', { name: 'Keep paused' })).toBeVisible();
			await expect(dialog.getByRole('checkbox', { name: 'Cool down nozzle' })).toBeChecked();
		} else if (id.startsWith('dashboard--')) {
			await expect(canvas.getByRole('heading', { name: 'Overview' })).toBeVisible();
			await expect(
				canvas.getByText('Temperature history loads separately from controls.')
			).toBeHidden();
		}
		const status = canvas.getByRole('region', { name: 'Print status' });
		if (id === 'dashboard--printing') {
			await expect(status.getByText('About 38 min remaining')).toBeVisible();
			await expect(status.getByRole('button', { name: 'Pause print' })).toBeEnabled();
			if (test.info().project.name === 'desktop')
				await expect(
					canvas.getByRole('slider', { name: /temperatures over the last/ })
				).toBeInViewport({ ratio: 1 });
		}
		if (id === 'dashboard--paused') {
			await expect(
				status.getByText('Check the printer and messages before resuming.')
			).toBeVisible();
			await expect(status.getByRole('button', { name: 'Resume print' })).toBeEnabled();
			await expect(status.getByText(/min remaining/)).toBeHidden();
		}
		if (id === 'dashboard--printing' || id === 'dashboard--paused') {
			// Offline commands reject explicitly. Verify the operator can actually
			// see the result, even where the secondary controls wrap to another row.
			await status.getByRole('button', { name: /^(Pause|Resume) print$/ }).click();
			const rejection = status.getByText('Storybook preview. No command was sent.');
			await expect(rejection).toBeInViewport({ ratio: 1 });
			const controls = status.getByRole('button').or(status.getByRole('link'));
			const bottom = await controls.evaluateAll((elements) =>
				Math.max(...elements.map((element) => element.getBoundingClientRect().bottom))
			);
			expect((await rejection.boundingBox())!.y).toBeGreaterThanOrEqual(bottom);
			await page.screenshot({ path: test.info().outputPath('rejected.png') });
			await page.reload();
			await expect(status.getByRole('button', { name: /^(Pause|Resume) print$/ })).toBeEnabled();
		}
		if (id === 'dashboard--reconnecting') {
			await expect(status.getByText('Last known print', { exact: true })).toBeVisible();
			await expect(
				status.getByRole('progressbar', { name: 'Last known print progress' })
			).toHaveAttribute('value', '42');
			await expect(status.getByText(/min remaining/)).toBeHidden();
			await expect(status.getByRole('button', { name: 'Stop print' })).toBeDisabled();
			await expect(status.getByRole('link', { name: 'Filament guide →' })).toBeVisible();
			const details = page.locator('details').filter({ hasText: 'Connection details' });
			await details.locator('summary').click();
			await expect(details).toContainText('Last known state');
			await expect(details).not.toContainText('Live state');
			await expect(details).toContainText('Disconnected');
			await expect(
				canvas.locator('#temperature-controls').getByText('Last known', { exact: true })
			).toHaveCount(2);
			await details.locator('summary').click();
		}
		if (id === 'dashboard--with-camera') {
			const image = canvas.getByRole('img', { name: 'Synthetic color bars' });
			await expect(image).toHaveJSProperty('naturalWidth', 320);
		}
		const recovery = canvas.getByRole('region', { name: 'Configuration recovery' });
		const heading = recovery.getByRole('heading', { name: recoveryHeadings[id], exact: true });
		if (id.startsWith('configuration-recovery--')) await expect(recovery).toBeVisible();
		if (recoveryHeadings[id]) await expect(heading).toBeVisible();
		if (id === 'configuration-recovery--external-repair') {
			await recovery.getByRole('button', { name: 'Review current file' }).click();
			await expect(recovery.getByRole('region', { name: 'Current saved file' })).toContainText(
				'Independent edit'
			);
			await expect(recovery.getByRole('button', { name: 'Finish recovery' })).toBeDisabled();
			await expect(recovery.getByRole('button', { name: /and restart/ })).toHaveCount(0);
		}
		if (id === 'configuration-recovery--unknown-outcome') {
			await expect(
				recovery.getByRole('button', { name: 'Check printer and saved settings' })
			).toBeEnabled();
			await expect(
				recovery.getByRole('button', { name: 'Revert changes and restart' })
			).toHaveCount(0);
		}
		if (id === 'configuration-recovery--unavailable')
			await expect(recovery.getByRole('button', { name: 'Refresh recovery status' })).toBeEnabled();
		if (id.endsWith('--long-diagnostic'))
			await expect(
				canvas.getByRole('region', { name: 'Klipper startup diagnostic' })
			).toBeVisible();
		if (id === 'configuration-recovery--startup-in-editor') {
			await expect(canvas.getByRole('link', { name: 'Review startup error' })).toBeVisible();
			await expect(canvas.getByText('Editor checks · 0 findings', { exact: true })).toBeVisible();
		}
		if (id === 'configuration-recovery--restored') {
			await expect(canvas.getByRole('button', { name: 'Export pre-restore file' })).toBeVisible();
			await expect(canvas.getByRole('button', { name: 'Export restored file' })).toBeVisible();
		}
		if (
			test.info().project.name === 'desktop' &&
			(id === 'configuration-recovery--applied' || id === 'configuration-recovery--startup-failure')
		) {
			const preceding = id === 'configuration-recovery--applied' ? appliedSource : invalidSource;
			const files = recovery.getByText('Saved files & recovery', { exact: true });
			await files.click();
			expect(await download(page, 'Export reviewed file', 'configuration-after.cfg')).toBe(
				preceding
			);
			await recovery
				.getByRole('checkbox', { name: /Restore the snapshot and restart Klipper/ })
				.check();
			await recovery.getByRole('button', { name: 'Revert changes and restart' }).click();
			await expect(recovery.getByRole('heading', { name: 'Configuration restored' })).toBeVisible({
				timeout: 10000
			});
			await files.click();
			expect(await download(page, 'Export pre-restore file', 'configuration-pre-restore.cfg')).toBe(
				preceding
			);
			expect(await download(page, 'Export restored file', 'configuration-restored.cfg')).toBe(
				previousSource
			);
			// Preserve the original scenario for the catalogue screenshot.
			await page.reload();
			await expect(heading).toBeVisible();
		}
		await page.evaluate(() => document.fonts.ready);
		if (enlarged)
			expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(
				'32px'
			);
		expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
			false
		);
		expect(errors).toEqual([]);
	});
}
