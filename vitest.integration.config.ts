import { defineConfig } from 'vite-plus';

export default defineConfig({
	test: {
		name: 'production-integration',
		environment: 'node',
		include: ['integration/**/*.test.mjs']
	}
});
