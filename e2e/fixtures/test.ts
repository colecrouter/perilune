import { test as base, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { startInstallation, type Connection } from './installation.ts';
import { authenticate } from '../../scripts/smoke-auth-helper.mjs';

type Fixtures = {
	connection: Connection;
	installation: Awaited<ReturnType<typeof startInstallation>>;
	printer: NonNullable<Fixtures['installation']['printer']>;
	owner: Page;
};

export const test = base.extend<Fixtures>({
	connection: ['simulator', { option: true }],
	installation: async ({ connection }, use, info) => {
		const app = await startInstallation(connection);
		try {
			await use(app);
		} finally {
			await app.close();
			if (info.status !== info.expectedStatus)
				await info.attach('server.log', { body: app.logs(), contentType: 'text/plain' });
		}
	},
	printer: async ({ installation }, use) => {
		if (!installation.printer)
			throw Error('Choose a read-only or configuration fixture for Moonraker access.');
		await use(installation.printer);
	},
	baseURL: async ({ installation }, use) => use(installation.origin),
	owner: async ({ installation, page, context }, use, info) => {
		const errors: string[] = [];
		const messages: string[] = [];
		context.on('weberror', (event) => errors.push(event.error().message));
		context.on('console', (entry) => {
			if (['warning', 'error'].includes(entry.type())) messages.push(entry.text());
			if (entry.type() === 'error' && entry.text().includes('during beforeunload'))
				errors.push(entry.text());
		});
		await authenticate(context, installation.origin, installation.database);
		await page.goto('/');
		await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
		await use(page);
		if (messages.length)
			await info.attach('console.log', { body: messages.join('\n'), contentType: 'text/plain' });
		expect(errors, 'Uncaught errors during the browser journey').toEqual([]);
	}
});

export async function register(page: Page, role: 'owner' | 'operator' | 'viewer') {
	await page.getByLabel('Your name').fill(`Fixture ${role}`);
	await page.getByLabel('Email', { exact: true }).fill(`${role}@example.test`);
	await page.getByLabel('Password', { exact: true }).fill(`fixture-${role}-password`);
	await page.getByRole('button', { name: 'Create account' }).click();
	await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
	await page.getByLabel('Email', { exact: true }).fill(`${role}@example.test`);
	await page.getByLabel('Password', { exact: true }).fill(`fixture-${role}-password`);
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
}

export const enrollOperator = (owner: Page, browser: Browser, origin: string) =>
	enroll(owner, browser, origin, 'operator');

export async function enroll(
	owner: Page,
	browser: Browser,
	origin: string,
	role: 'operator' | 'viewer'
) {
	await owner.goto('/account');
	await owner.getByRole('combobox', { name: 'Access' }).selectOption(role);
	await owner.getByRole('button', { name: 'Create invitation' }).click();
	const invite = await owner.getByLabel(/Single-use link/).inputValue();
	const guest = await browser.newPage({ baseURL: origin });
	try {
		await guest.goto(invite);
		await register(guest, role);
		return await guest.context().cookies(origin);
	} finally {
		await guest.close();
	}
}

// The document can fit while one reading overlaps its neighbour.
export async function expectContentsFit(items: Locator) {
	expect(
		await items.evaluateAll((nodes) =>
			nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent)
		),
		'Readings must fit their own controls'
	).toEqual([]);
}

// Capture the current viewport before Playwright can auto-scroll to the next
// target. A full-page image alone cannot show what the operator sees on arrival.
export async function capture(page: Page, name: string, fullPage = false) {
	await page.evaluate(() => document.fonts.ready);
	await expect(page.locator('vite-error-overlay')).toHaveCount(0);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		),
		`Horizontal overflow at ${name}`
	).toBeLessThanOrEqual(0);
	await page.screenshot({
		path: test.info().outputPath(`${name}-${page.viewportSize()?.width}.png`),
		fullPage,
		animations: 'disabled'
	});
}
export { expect };

export async function captureDesktop(page: Page, name: string) {
	const viewport = page.viewportSize();
	if (!viewport) throw Error('The journey must set a viewport');
	try {
		await page.setViewportSize({ width: 1440, height: 900 });
		await capture(page, name);
		await capture(page, `${name}-page`, true);
	} finally {
		await page.setViewportSize(viewport);
	}
}
