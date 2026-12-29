import { appliedSource, previousSource } from '../stories/fixtures/klipper.ts';
import { test, expect } from './fixtures/test.ts';
import { download, openConfiguration, rawEditor, reviewDraft } from './configuration.ts';

test.use({ connection: 'configuration', viewport: { width: 320, height: 800 } });

test('reconnecting an open configuration review requires fresh restart consent', async ({
	owner: page,
	context,
	printer
}) => {
	await openConfiguration(page);
	const editor = await rawEditor(page);
	await editor.fill(appliedSource);
	await reviewDraft(page);
	const review = page.getByRole('dialog', { name: 'Review printer.cfg' });
	const restart = review.getByRole('checkbox', { name: /Restart Klipper after saving/ });
	const apply = review.getByRole('button', { name: 'Apply and restart Klipper' });
	await restart.check();
	await expect(apply).toBeEnabled();

	// A brief outage between recovery polls must also revoke restart consent.
	await context.setOffline(true);
	await context.setOffline(false);
	await expect(restart).toBeVisible();
	await expect(restart).not.toBeChecked();
	await expect(apply).toBeDisabled();
	await restart.check();
	await expect(apply).toBeEnabled();

	await context.setOffline(true);
	await expect(review.getByRole('button', { name: 'Export reviewed draft' })).toBeEnabled();
	await expect(restart).toHaveCount(0);
	await context.setOffline(false);
	await expect(restart).toBeVisible();
	await expect(restart).not.toBeChecked();
	await expect(apply).toBeDisabled();
	await expect(
		review.getByRole('checkbox', { name: 'I reviewed the source changes.' })
	).toBeChecked();
	await expect(review.getByLabel('Proposed source')).toContainText('max_velocity: 180');

	await restart.check();
	await expect(apply).toBeEnabled();
	await review.getByRole('button', { name: 'Keep editing' }).click();
	await expect(editor).toBeEditable();
	expect(await download(page, 'Export draft', 'printer.cfg')).toBe(appliedSource);
	expect(printer.source).toBe(previousSource);
	printer.assertTraffic();
});
