import { expect, test, vi } from 'vite-plus/test';
import { render } from 'vitest-browser-svelte';
import { initialSnapshot, type ActionRecord } from '#lib/domain/printer.js';
import IdleFilamentControls from './IdleFilamentControls.svelte';

test('checks the queued receipt after reconnect when the live snapshot has no receipt', async () => {
	const snapshot = initialSnapshot();
	snapshot.job.state = 'cancelled';
	const queued: ActionRecord = {
		id: '',
		label: 'Feed filament',
		status: 'queued',
		createdAt: Date.now(),
		message: null
	};
	const onSubmit = vi.fn(async ({ runId }: { runId: string }) => ({ ...queued, id: runId }));
	const onCheckReceipt = vi.fn(async (id: string): Promise<ActionRecord> => ({
		...queued,
		id,
		status: 'completed'
	}));
	const screen = await render(IdleFilamentControls, {
		snapshot,
		accountId: crypto.randomUUID(),
		connected: true,
		onSubmit,
		onCheckReceipt
	});
	await screen.getByRole('checkbox', { name: /Filament is loaded/ }).click();
	await screen.getByRole('button', { name: 'Feed 5 mm', exact: true }).click();
	await expect.element(screen.getByText(/Filament move receipt: queued/)).toBeVisible();
	await screen.rerender({ connected: false });
	const check = screen.getByRole('button', { name: 'Check receipt' });
	await expect.element(check).toBeDisabled();
	await screen.rerender({ connected: true });
	await check.click();
	await expect.element(screen.getByText(/Filament move receipt: completed/)).toBeVisible();
	expect(onCheckReceipt).toHaveBeenCalledWith(onSubmit.mock.calls[0]?.[0].runId);
	expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('requires explicit acknowledgement to clear an unknown simulator receipt', async () => {
	const snapshot = initialSnapshot();
	snapshot.job.state = 'cancelled';
	const onSubmit = vi.fn(async ({ runId }: { runId: string }): Promise<ActionRecord> => ({
		id: runId,
		label: 'Retract filament',
		status: 'unknown',
		createdAt: Date.now(),
		message: null
	}));
	const screen = await render(IdleFilamentControls, {
		snapshot,
		accountId: crypto.randomUUID(),
		connected: true,
		onSubmit,
		onCheckReceipt: vi.fn()
	});
	const confirm = screen.getByRole('checkbox', { name: /Filament is loaded/ });
	const retract = screen.getByRole('button', { name: 'Retract 5 mm', exact: true });
	await confirm.click();
	await retract.click();
	await expect.element(screen.getByText(/Filament move receipt: unknown/)).toBeVisible();
	await confirm.click();
	await expect.element(retract).toBeDisabled();
	await screen.getByRole('button', { name: 'I checked the simulator state' }).click();
	await expect.element(retract).toBeEnabled();
	expect(onSubmit).toHaveBeenCalledTimes(1);
});
