import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { preview, type PreviewServer } from 'vite';

const outDir = 'test-results/storybook';
const storyId = 'components-layout-state-gallery--default';
const { entries } = JSON.parse(readFileSync(`${outDir}/index.json`, 'utf8')) as {
	entries: Record<string, { id: string; type: string }>;
};

if (entries[storyId]?.type !== 'story' || entries[storyId].id !== storyId)
	throw Error(`Missing required Storybook story: ${storyId}`);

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

test(storyId, async ({ page }) => {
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

	await page.goto(`${base}iframe.html?id=${storyId}&viewMode=story`);
	const canvas = page.locator('#storybook-root');
	await expect(canvas.getByRole('heading', { name: 'Layout state gallery' })).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	if (enlarged)
		expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(
			'32px'
		);
	await page.screenshot({ path: test.info().outputPath('first-viewport.png') });

	const draft = canvas.getByRole('textbox', { name: 'Retained fixture draft' });
	await draft.fill('My unsaved work');

	const measure = () =>
		page.evaluate(() => {
			const node = (selector: string) => {
				const element = document.querySelector<HTMLElement>(selector);
				if (!element) throw Error(`Missing fixture element: ${selector}`);
				return element;
			};
			const top = (element: HTMLElement) => element.getBoundingClientRect().top + window.scrollY;
			return {
				noticeHeight: node('.workflow-notice').getBoundingClientRect().height,
				submitTop: top(node('.fixture-submit')),
				submitOffset: top(node('.fixture-submit')) - top(node('.feedback-fixture')),
				heaterTop: top(node('#nozzle-target')),
				reviewTop: top(node('.review-submit')),
				reviewOffset: top(node('.review-submit')) - top(node('.review-frame')),
				overflow: document.documentElement.scrollWidth > window.innerWidth
			};
		});

	const initial = await measure();
	expect(initial.overflow).toBe(false);

	for (const state of ['Loading', 'Pending', 'Success', 'Error', 'Reconnect', 'Ready'] as const) {
		const button = canvas.getByRole('button', { name: state, exact: true });
		await button.click();
		await expect(button).toHaveAttribute('aria-pressed', 'true');
		if (state === 'Loading') {
			await expect(canvas.getByRole('status', { name: 'Loading fixture review' })).toBeVisible();
			await expect(canvas.getByRole('button', { name: 'Apply fixture' })).toBeDisabled();
			await page.screenshot({ path: test.info().outputPath('loading.png'), fullPage: true });
		} else if (state === 'Pending') {
			await expect(canvas.getByRole('button', { name: 'Save fixture' })).toBeDisabled();
			await expect(canvas.getByRole('button', { name: 'Apply fixture' })).toBeDisabled();
		} else if (state === 'Success') {
			await expect(canvas.getByText('Fixture saved.', { exact: true })).toBeVisible();
		} else if (state === 'Error') {
			await expect(canvas.getByText('Operation needs review', { exact: true })).toBeVisible();
			await expect(
				canvas.getByRole('region', { name: 'Fixture feedback' }).getByRole('alert')
			).toBeVisible();
			await page.screenshot({ path: test.info().outputPath('error.png'), fullPage: true });
		} else if (state === 'Reconnect') {
			await expect(canvas.getByText('The draft below is retained.', { exact: true })).toBeVisible();
			await expect(canvas.getByRole('button', { name: 'Set', exact: true })).toBeDisabled();
			await page.screenshot({ path: test.info().outputPath('reconnect.png'), fullPage: true });
		}

		const current = await measure();
		expect(current.noticeHeight).toBe(initial.noticeHeight);
		expect(current.submitOffset).toBe(initial.submitOffset);
		expect(current.reviewOffset).toBe(initial.reviewOffset);
		if (!enlarged) {
			expect(current.submitTop).toBe(initial.submitTop);
			expect(current.heaterTop).toBe(initial.heaterTop);
			expect(current.reviewTop).toBe(initial.reviewTop);
		}
		expect(current.overflow).toBe(false);
		await expect(draft).toHaveValue('My unsaved work');
	}

	// Exercise the synthetic local heater target update without network requests.
	const heaterInput = canvas.getByRole('spinbutton', { name: 'Nozzle target' });
	await heaterInput.fill('205');
	await canvas.getByRole('button', { name: 'Set', exact: true }).click();
	await expect(canvas.getByText('Target 205°C', { exact: true })).toBeVisible();
	await expect(canvas.getByRole('button', { name: 'Success', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(draft).toHaveValue('My unsaved work');
	expect(errors).toEqual([]);
});
