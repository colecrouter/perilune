import type { StorybookConfig } from '@storybook/svelte-vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';

const fixture = fileURLToPath(new URL('./transport.ts', import.meta.url));

export default {
	stories: ['../stories/**/*.stories.ts'],
	staticDirs: [{ from: '../static/brand', to: '/brand' }],
	// The production Kit plugin would register real server and command modules.
	// The catalogue compiles the same Svelte UI with an offline transport instead.
	framework: {
		name: '@storybook/svelte-vite',
		options: { builder: { viteConfigPath: null } }
	},
	viteFinal(config) {
		return mergeConfig(config, {
			envDir: false,
			plugins: [svelte({ configFile: false, compilerOptions: { experimental: { async: true } } })],
			resolve: {
				alias: [
					{ find: /^\$app\/(state|paths|navigation)$/, replacement: fixture },
					{ find: /^.*\.remote\.js$/, replacement: fixture }
				]
			}
		});
	}
} satisfies StorybookConfig;
