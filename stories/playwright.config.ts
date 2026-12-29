import { defineConfig } from '@playwright/test';

export default defineConfig({
	testMatch: '*.spec.ts',
	outputDir: '../test-results/stories',
	forbidOnly: Boolean(process.env.CI),
	workers: 2,
	use: {
		headless: true,
		serviceWorkers: 'block',
		reducedMotion: 'reduce',
		timezoneId: 'UTC',
		screenshot: { mode: 'on', fullPage: true },
		trace: 'retain-on-failure'
	},
	projects: [
		{ name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
		{ name: 'phone', use: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' } },
		{ name: 'narrow', use: { viewport: { width: 320, height: 740 } } },
		{ name: 'enlarged', use: { viewport: { width: 320, height: 740 } } }
	]
});
