import { expect, it } from 'vite-plus/test';

it('keeps unmatched component requests away from the application server', async () => {
	const response = await fetch('/health');
	expect(response.status).toBe(404);
	expect(await response.text()).toBe('No component fixture for this request.');
});
