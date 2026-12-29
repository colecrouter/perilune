import { expect, test, vi } from 'vite-plus/test';
import { render } from 'vitest-browser-svelte';
import { initialSnapshot } from '#lib/domain/printer.js';
import CurrentJob from './CurrentJob.svelte';

test('finished jobs replace active progress with a review action, never an automatic retry', async () => {
	const snapshot = structuredClone(initialSnapshot());
	snapshot.job.state = 'complete';
	snapshot.job.progress = 100;
	snapshot.job.filename = 'bracket & base.gcode';
	const onRepeat = vi.fn();
	const screen = await render(CurrentJob, { snapshot, onRepeat });
	await expect.element(screen.getByRole('heading', { name: 'Print complete' })).toBeVisible();
	await expect.element(screen.getByRole('progressbar')).not.toBeInTheDocument();
	await expect.element(screen.getByRole('button', { name: 'Pause print' })).not.toBeInTheDocument();
	await screen.getByRole('button', { name: 'Print again' }).click();
	expect(onRepeat).toHaveBeenCalledWith(snapshot.job.runId, snapshot.job.filename);
	await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, state: 'error' } } });
	await expect.element(screen.getByRole('button', { name: 'Review & retry' })).toBeVisible();
	await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, state: 'standby' } } });
	await expect.element(screen.getByRole('link', { name: 'Choose a file' })).toBeVisible();
});

test('leaves active and paused print status and actions to the shared notice', async () => {
	const snapshot = initialSnapshot();
	const screen = await render(CurrentJob, { snapshot });
	for (const state of ['printing', 'paused'] as const) {
		await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, state } } });
		await expect.element(screen.getByRole('progressbar')).not.toBeInTheDocument();
		await expect.element(screen.getByRole('button')).not.toBeInTheDocument();
		await expect.element(screen.getByRole('heading')).not.toBeInTheDocument();
	}
});

test('keeps the last failure actionable without suggesting a restart from the library', async () => {
	const snapshot = initialSnapshot();
	snapshot.job.state = 'error';
	const screen = await render(CurrentJob, { snapshot, inLibrary: true });
	await expect.element(screen.getByRole('heading', { name: 'Print interrupted' })).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Printer messages' }))
		.toHaveAttribute('href', '/console');
	await expect.element(screen.getByRole('button')).not.toBeInTheDocument();
	await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, state: 'standby' } } });
	await expect.element(screen.getByRole('link')).not.toBeInTheDocument();
});
