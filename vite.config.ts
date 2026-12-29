import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import legacy from 'vite-plugin-sveltekit-legacy';
import { defineConfig } from 'vite-plus';
import { playwright } from '@vitest/browser-playwright';
import { tasks } from './scripts/tasks.mjs';

export default defineConfig({
	run: { tasks, cache: false },
	fmt: {
		useTabs: true,
		singleQuote: true,
		trailingComma: 'none',
		ignorePatterns: [
			'**/*.svelte',
			'src/lib/server/reference/Config_Reference.md',
			'src/lib/server/reference/COPYING'
		]
	},
	lint: {
		options: { typeAware: true, typeCheck: false },
		overrides: [
			{
				files: ['src/routes/**/*.ts', 'src/lib/server/**/*.ts'],
				rules: {
					'no-restricted-imports': [
						'error',
						{
							patterns: [
								{
									regex: '(^|/)runtime(\\.[cm]?[jt]s)?$',
									message: 'Use a named executor from server/scopes and request its capabilities.'
								},
								{
									regex: '(^|/)auth/index(\\.[cm]?[jt]s)?$',
									allowImportNames: ['sameOrigin', 'installationOrigin', 'mailEnabled'],
									message: 'Use server/authority for the current request.'
								}
							]
						}
					]
				}
			},
			{
				// The composition root binds the auth service to the named request executors.
				files: ['src/lib/server/scopes.ts'],
				rules: { 'no-restricted-imports': 'off' }
			}
		]
	},
	plugins: [
		sveltekit({
			adapter: adapter(),
			// Kit can receive unmatched requests from a browser component test.
			// Never load the installation, its database or printer workers there.
			...(process.env.VITEST === 'true'
				? { files: { hooks: { server: 'src/testing/hooks.server' } } }
				: {}),
			experimental: { remoteFunctions: true },
			compilerOptions: { experimental: { async: true } },
			inspector: true
		}),
		...legacy({ modernTargets: ['Safari >= 16.4', 'Chrome >= 110', 'Firefox >= 115'] }).map(
			(plugin) => ({
				...plugin,
				// Kit's worker uses a fixed output filename. Legacy polyfills must never overwrite it.
				applyToEnvironment: (environment: { name: string }) => environment.name === 'client'
			})
		)
	],
	ssr: { noExternal: ['@tanstack/svelte-table', '@tanstack/svelte-store', 'web-push-browser'] },
	test: {
		maxWorkers: 4,
		expect: { poll: { timeout: 3000 } },
		projects: [
			{
				extends: true,
				test: {
					name: 'domain',
					environment: 'node',
					include: ['src/**/*.test.ts'],
					exclude: ['src/**/*.browser.test.ts']
				}
			},
			{
				extends: true,
				optimizeDeps: {
					// Discover component dependencies before the first browser workers import them.
					entries: ['src/**/*.browser.test.ts'],
					include: ['vite-plus/test/browser', 'vitest-browser-svelte', 'effect']
				},
				test: {
					name: 'browser',
					include: ['src/**/*.browser.test.ts'],
					browser: {
						enabled: true,
						headless: true,
						provider: playwright(),
						instances: [{ browser: 'chromium' }]
					}
				}
			}
		]
	}
});
