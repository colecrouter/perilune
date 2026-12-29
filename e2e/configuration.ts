import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';

export async function openConfiguration(page: Page) {
	await page.goto('/configuration');
	await expect(page).toHaveTitle('Configuration · Perilune');
	await expect(page.getByRole('heading', { name: 'printer.cfg', exact: true })).toBeVisible();
	await expect(page.locator('[data-config-ready="true"]')).toBeVisible();
}

export async function rawEditor(page: Page) {
	await page.getByRole('button', { name: 'Raw source', exact: true }).click();
	const editor = page.getByRole('textbox', { name: 'Editable configuration source' });
	await expect(editor).toBeEditable();
	return editor;
}

export async function reviewDraft(page: Page) {
	await page.getByRole('button', { name: 'Review changes…' }).click();
	await page.getByRole('checkbox', { name: 'I reviewed the source changes.' }).check();
}

// CodeMirror virtualizes long files. Verify the complete exported bytes instead.
export async function download(page: Page, action: string, filename: string) {
	const button = page.getByRole('button', { name: action, exact: true });
	await expect(button).toBeVisible();
	const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
	expect(file.suggestedFilename()).toBe(filename);
	return readFile(await file.path(), 'utf8');
}
