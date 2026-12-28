import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: './e2e',
	outputDir: 'test-results/e2e',
	forbidOnly: Boolean(process.env.CI),
	workers: 2,
	fullyParallel: true,
	timeout: 60_000,
	expect: { timeout: 10_000 },
	reporter: 'list',
	use: {
		browserName: 'chromium',
		headless: true,
		actionTimeout: 10_000,
		navigationTimeout: 20_000,
		viewport: { width: 1440, height: 1000 },
		colorScheme: 'light',
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure'
	}
});
