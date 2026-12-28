import { expect, test } from './fixtures/test.ts';

test.use({ connection: 'read-only' });

for (const view of ['job details', 'print start review']) {
	test(`signing out cancels an in-flight ${view} read`, async ({ owner: page, printer }) => {
		await page.goto('/jobs');
		const link = page.getByRole('link', { name: 'slow-inspection.gcode', exact: true });
		await expect(link).toBeVisible();
		const href = new URL((await link.getAttribute('href'))!, page.url());
		const id = href.pathname.split('/').at(-1)!;
		await page.goto('/account');
		const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
		await expect(signOut).toBeEnabled();
		// Keep the second request independent of page navigation. Only session
		// revocation, not a browser abort, should close the upstream read.
		const pending = page.request.get(
			view === 'job details' ? href.href : `/actions?intent=start&fileId=${id}`
		);
		await expect.poll(() => printer.inspection).toBe('pending');
		await signOut.click();
		await expect.poll(() => printer.inspection, { timeout: 4000 }).toBe('cancelled');
		const response = await pending;
		expect(response.status()).toBe(401);
		expect(await response.text()).not.toContain('slow-inspection.gcode');
		await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
		printer.assertTraffic();
	});
}
