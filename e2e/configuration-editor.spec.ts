import { DatabaseSync } from 'node:sqlite';
import type { Page } from '@playwright/test';
import { test, expect, capture } from './fixtures/test.ts';
import { download, openConfiguration, rawEditor, reviewDraft } from './configuration.ts';

const velocity = (page: Page) =>
	page.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
const source = (page: Page) => download(page, 'Export draft', 'printer.cfg');
const editable = (text: string) =>
	text.replace(/\r?\n#\*#.*SAVE_CONFIG[\s\S]*$/, '').replace(/\r\n/g, '\n');

async function save(page: Page) {
	await reviewDraft(page);
	await page.getByRole('button', { name: 'Save simulator file' }).click();
}

const saved = (page: Page) =>
	page.getByText('Simulator file saved. Running printer settings were not changed.', {
		exact: true
	});

test('guided edits survive raw editing, file changes and failed navigation', async ({
	owner: page,
	installation
}) => {
	await openConfiguration(page);
	const original = await source(page);
	await velocity(page).fill('180');
	const editor = await rawEditor(page);
	const draft = editable(await source(page));
	expect(draft).toContain('max_velocity: 180 # mm/s');
	expect(await editor.textContent()).not.toContain('SAVE_CONFIG');
	const reference = page.locator('summary').filter({ hasText: 'Find or add a setting' });
	await reference.click();
	await page.getByRole('searchbox', { name: 'Find a setting' }).fill('max_z_velocity');
	await page.getByRole('button', { name: /max_z_velocity/ }).click();
	const value = page.getByRole('textbox', { name: 'Explicit value' });
	const add = page.getByRole('button', { name: 'Add to draft' });
	await expect(value).toHaveValue('');
	await expect(add).toBeDisabled();
	await value.fill('12');
	await expect(add).toBeDisabled();
	await page.getByRole('checkbox', { name: /I checked included files/ }).check();
	await add.click();
	expect(await source(page)).toContain('max_z_velocity: 12');
	// The new setting is only a proposal. Check a fresh read before editing the draft again.
	const reader = await page.context().newPage();
	await openConfiguration(reader);
	expect(await source(reader)).toBe(original);
	await reader.close();
	await page.setViewportSize({ width: 320, height: 800 });
	await capture(page, 'reference', true);
	await page.setViewportSize({ width: 1440, height: 1000 });
	await editor.fill(draft);
	await reference.click();

	const files = page.getByRole('navigation', { name: 'Configuration files' });
	const printer = files.getByRole('link', { name: /printer.cfg/ });
	await files.getByRole('link', { name: 'material-notes.yaml' }).click();
	await expect(
		page.getByRole('heading', { name: 'material-notes.yaml', exact: true })
	).toBeVisible();
	await printer.click();
	await expect(page.getByRole('heading', { name: 'printer.cfg', exact: true })).toBeVisible();
	expect(editable(await source(page))).toBe(draft);

	// Another writer removes a file after listing, before the operator opens it.
	const database = new DatabaseSync(installation.database);
	try {
		database.prepare("DELETE FROM config_files WHERE path='macros.cfg'").run();
	} finally {
		database.close();
	}
	await files.getByRole('link', { name: 'macros.cfg', exact: true }).click();
	const missing = page.getByRole('heading', { name: 'Could not open that file' });
	await expect(missing).toBeVisible();
	const retained = await source(page);
	expect(editable(retained)).toBe(draft);
	await printer.click();
	await expect(missing).toBeHidden();
	expect(await source(page)).toBe(retained);
	await save(page);
	await expect(saved(page)).toBeVisible();
	await page.reload();
	expect(await source(page)).toBe(retained);
});

test('concurrent saves preserve the protected tail, conflicting draft and restorable backup', async ({
	owner: page,
	context
}) => {
	await openConfiguration(page);
	const other = await context.newPage();
	await openConfiguration(other);
	await velocity(page).fill('180');
	await save(page);
	await expect(saved(page)).toBeVisible();
	// Reload the winning tab to inspect what the server persisted. The other tab
	// deliberately keeps its stale revision until it attempts its own save.
	await page.reload();
	await expect(velocity(page)).toHaveValue('180');
	const stored = await source(page);
	expect(stored).toContain('max_velocity: 180');
	expect(stored).toContain('#*# z_offset = 1.200');

	await velocity(other).fill('170');
	await save(other);
	await expect(other.getByRole('heading', { name: 'A newer saved file exists' })).toBeVisible();
	await expect(velocity(other)).toHaveValue('170');
	await capture(other, 'concurrent-edits', true);
	const backups = page.getByRole('combobox', { name: 'Backup', exact: true });
	await expect(backups.getByRole('option')).toHaveCount(2);
	await backups.selectOption({ index: 1 });
	await page.getByRole('button', { name: 'Load backup into draft…' }).click();
	await expect(velocity(page)).toHaveValue('200');
	await save(page);
	await expect(saved(page)).toBeVisible();
	await page.reload();
	await expect(velocity(page)).toHaveValue('200');
	expect(await source(page)).toContain('#*# z_offset = 1.200');
});

test('offline checks and reconnects retain edits', async ({ owner: page, context }) => {
	await openConfiguration(page);
	const editor = await rawEditor(page);
	const draft = editable(await source(page)) + '# my draft\n';
	await editor.fill(draft);
	const check = page.getByRole('button', { name: 'Check saved version' });
	await context.setOffline(true);
	await check.click();
	await expect(page.getByRole('alert')).toBeVisible();
	await capture(page, 'offline-check');
	expect(editable(await source(page))).toBe(draft);
	await context.setOffline(false);
	await check.click();
	await expect(page.getByText('Saved version checked.', { exact: true })).toBeVisible();
	await expect(page.getByRole('alert')).toBeHidden();
	expect(editable(await source(page))).toBe(draft);
	await capture(page, 'configuration-desktop', true);
	await page.setViewportSize({ width: 320, height: 800 });
	await capture(page, 'configuration-mobile', true);
});
