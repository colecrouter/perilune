export const tasks = {
	dev: 'vp dev --port 4181',
	build: 'vp build',
	preview: 'vp preview',
	prepare:
		'patch-package --error-on-fail && effect-tsgo patch --typescript --tsrs && svelte-kit sync',
	check:
		'svelte-kit sync && tsrs --noEmit && rsvelte typecheck && tsrs --noEmit --project src/service-worker/tsconfig.json',
	'check:watch': 'svelte-kit sync && tsrs --noEmit --watch',
	start: 'node scripts/server.mjs',
	test: 'vp test run',
	lint: 'vp lint && rsvelte lint -c rsvelte-lint.json src stories',
	format: 'vp fmt && rsvelte format -c rsvelte-format.json "src/**/*.svelte" "stories/**/*.svelte"',
	'format:check':
		'vp fmt --check && rsvelte format -c rsvelte-format.json --check "src/**/*.svelte" "stories/**/*.svelte"',
	validate: 'vp run validate:checks && vp run build',
	'test:simulator':
		'vp run build && vp run test:integration && node scripts/smoke-suite.mjs all --full && vp run test:e2e && vp run test:e2e:slow && vp run test:camera:setup',
	'test:production:all': 'node scripts/smoke-suite.mjs all',
	'test:smoke': 'node scripts/smoke.mjs',
	'test:production:extended': 'node scripts/smoke.mjs --full',
	'test:backup': 'node --test scripts/backup.test.mjs scripts/restore.test.mjs',
	'test:compose': 'node scripts/check-compose.mjs',
	'test:release':
		'node --test scripts/release/bundle.test.mjs scripts/release/manifest-identity.test.mjs scripts/release/wiki.test.mjs && node scripts/check-docs.mjs',
	'test:smoke:live': 'node scripts/smoke-live.mjs',
	'test:smoke:camera': 'node scripts/smoke-camera.mjs',
	'test:smoke:auth': 'node scripts/smoke-auth.mjs',
	'test:smoke:jobs': 'node scripts/smoke-jobs.mjs',
	'test:smoke:mesh-probe': 'node scripts/smoke-mesh-probe.mjs',
	'test:smoke:calibration': 'node scripts/smoke-calibration.mjs',
	'test:smoke:live-mesh': 'node scripts/smoke-live-mesh.mjs',
	'test:integration': 'vp test run --config vitest.integration.config.ts',
	'test:smoke:console': 'node scripts/smoke-console.mjs',
	'test:smoke:progressive': 'node scripts/smoke-progressive.mjs',
	'test:smoke:live-actions': 'node scripts/smoke-live-actions.mjs',
	'validate:checks':
		'vp run format:check && vp run lint && vp run check && vp run test && vp run test:backup && vp run test:release && node scripts/smoke-suite.mjs --check && vp run check:e2e && vp run build:storybook && vp run test:stories',
	'test:smoke:account-email': 'node scripts/smoke-account-email.mjs',
	'generate:config-language': 'node scripts/generate-config-language.mjs',
	'test:camera:setup': 'node scripts/smoke-camera-setup.mjs',
	'test:camera:media':
		'node scripts/probe-camera-companion.mjs && node scripts/probe-camera-raw.mjs',
	'test:accessibility': 'node scripts/smoke-readiness.mjs --full',
	'test:smoke:readiness': 'node scripts/smoke-readiness.mjs',
	storybook: 'storybook dev --host 127.0.0.1 -p 6006 --disable-telemetry',
	'build:storybook': 'storybook build --disable-telemetry --output-dir test-results/storybook',
	'check:e2e': 'tsrs --noEmit --project e2e/tsconfig.json',
	'test:e2e': 'playwright test --grep-invert @slow',
	'test:e2e:slow': 'playwright test --grep @slow --output test-results/e2e-slow',
	'test:stories': 'playwright test -c stories/playwright.config.ts'
};
