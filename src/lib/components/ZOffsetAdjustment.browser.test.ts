import { afterEach, expect, test, vi } from 'vite-plus/test';
import { page } from 'vite-plus/test/browser';
import { render } from 'vitest-browser-svelte';
import ZOffsetAdjustment from './ZOffsetAdjustment.svelte';
import '#lib/styles.css';

afterEach(() => page.viewport(1280, 720));

test('keeps the candidate and adjustment controls together on narrow screens', async () => {
	await page.viewport(320, 844);
	const onAdjust = vi.fn();
	const screen = await render(ZOffsetAdjustment, {
		candidate: -0.05,
		baseline: 0,
		blocked: false,
		step: 0.01,
		onAdjust,
		onContinue: vi.fn()
	});
	screen.container.classList.add('page-frame', 'serif');
	const candidate = screen.getByRole('status');
	const closer = screen.getByRole('button', { name: 'Z − · closer' });
	await expect.element(candidate.getByText('-0.050 mm', { exact: true })).toBeVisible();
	await expect.element(screen.getByText(/Range −2 to \+2 mm/)).toBeVisible();
	const candidateBottom = candidate.element().getBoundingClientRect().bottom;
	const controls = closer.element().getBoundingClientRect();
	expect(controls.bottom - candidateBottom).toBeLessThan(180);
	expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);

	const increment = screen.getByRole('button', { name: '0.05 mm', exact: true });
	await increment.click();
	await expect.element(increment).toHaveAttribute('aria-pressed', 'true');
	await closer.click();
	expect(onAdjust).toHaveBeenCalledExactlyOnceWith(-0.05);
	await screen.rerender({ candidate: -0.1, blocked: true });
	await expect.element(candidate.getByText('-0.100 mm', { exact: true })).toBeVisible();
	await expect.element(closer).toBeDisabled();
	await screen.rerender({ blocked: false });
	await expect.element(closer).toBeEnabled();
});

test('disables adjustment beyond either simulator limit', async () => {
	const screen = await render(ZOffsetAdjustment, {
		candidate: 2,
		baseline: 0,
		blocked: false,
		step: 0.005,
		onAdjust: vi.fn(),
		onContinue: vi.fn()
	});
	const farther = screen.getByRole('button', { name: 'Z + · farther' });
	const closer = screen.getByRole('button', { name: 'Z − · closer' });
	await expect.element(farther).toBeDisabled();
	await expect.element(closer).toBeEnabled();
	await screen.rerender({ candidate: -2 });
	await expect.element(farther).toBeEnabled();
	await expect.element(closer).toBeDisabled();
});
