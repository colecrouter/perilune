import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser';
import '#lib/styles.css';
import { render } from 'vitest-browser-svelte';
import {
	printActionJournal,
	createPrintActionJournal
} from '#lib/client/print-action-journal.svelte.js';
import { submitTrackedPrintAction } from '#lib/client/submit-print-action.js';
import PrintNotice from './PrintNotice.svelte';
import { initialSnapshot, type ActionRecord } from '#lib/domain/printer.js';
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
	window.localStorage.clear();
	printActionJournal.activate('owner');
	printActionJournal.refresh();
});
const printing = () => {
	const snapshot = initialSnapshot();
	snapshot.job = {
		...snapshot.job,
		filename: 'part.gcode',
		runId: 'run-a',
		state: 'printing',
		progress: 42,
		remainingMinutes: 18
	};
	return snapshot;
};
test('shared status retains progress through reconnect, respects roles, and clears on completion', async () => {
	const snapshot = printing();
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop: vi.fn()
	});
	await expect
		.element(screen.getByRole('progressbar', { name: 'Print progress' }))
		.toHaveAttribute('value', '42');
	await expect.element(screen.getByText('About 18 min remaining', { exact: true })).toBeVisible();
	await screen.rerender({ available: false });
	await expect.element(screen.getByText('Last known print', { exact: true })).toBeVisible();
	await expect.element(screen.getByText(/Live updates disconnected/)).toBeVisible();
	await expect
		.element(screen.getByRole('progressbar', { name: 'Last known print progress' }))
		.toHaveAttribute('value', '42');
	await expect.element(screen.getByText(/min remaining/)).not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
		.toBeDisabled();
	await screen.rerender({ available: true, role: 'viewer' });
	await expect.element(screen.getByText('About 18 min remaining', { exact: true })).toBeVisible();
	await expect
		.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
		.not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('button', { name: 'Stop print', exact: true }))
		.not.toBeInTheDocument();
	await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, state: 'complete' } } });
	await expect
		.element(screen.getByRole('region', { name: 'Print status' }))
		.not.toBeInTheDocument();
});
test('stop review keeps choices across reconnects but never transfers them to a new run', async () => {
	const snapshot = printing();
	const submitStop = vi.fn().mockResolvedValue({ id: 'receipt' });
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop
	});
	await screen.getByRole('button', { name: 'Stop print', exact: true }).click();
	const bed = screen.getByRole('checkbox', { name: 'Cool down bed', exact: true });
	const confirm = screen
		.getByRole('dialog')
		.getByRole('button', { name: 'Stop print', exact: true });
	await bed.click();
	await screen.rerender({ available: false });
	await expect.element(bed).not.toBeChecked();
	await expect.element(bed).toBeDisabled();
	await expect.element(confirm).toBeDisabled();
	await screen.rerender({
		available: true,
		snapshot: {
			...snapshot,
			heaters: { ...snapshot.heaters, bed: { current: 60, target: 80 } },
			job: { ...snapshot.job, progress: 43 }
		}
	});
	await expect.element(bed).not.toBeChecked();
	await expect.element(confirm).toBeEnabled();
	await expect.element(screen.getByText('The bed will stay heated after stopping.')).toBeVisible();
	await screen.rerender({ snapshot: { ...snapshot, job: { ...snapshot.job, runId: 'run-b' } } });
	await expect.element(confirm).toBeDisabled();
	await expect.element(bed).toBeChecked();
	await expect.element(screen.getByText(/The displayed print changed or ended/)).toBeVisible();
	expect(submitStop).not.toHaveBeenCalled();
	await screen.getByRole('button', { name: 'Keep printing', exact: true }).click();
	await screen.getByRole('button', { name: 'Stop print', exact: true }).click();
	await expect.element(bed).toBeChecked();
	await confirm.click();
	expect(submitStop).toHaveBeenCalledWith(
		expect.objectContaining({
			accountId: 'owner',
			command: expect.objectContaining({
				type: 'cancel',
				expectedJob: { filename: 'part.gcode', runId: 'run-b' },
				coolBed: true,
				coolNozzle: true
			})
		})
	);
});
test('Space opens the progressive stop link for a paused job and dismissing clears the choices', async () => {
	const snapshot = printing();
	snapshot.job.state = 'paused';
	const submitStop = vi.fn();
	const screen = await render(PrintNotice, {
		snapshot,
		role: 'owner',
		userId: 'owner',
		submitStop
	});
	const stop = screen.getByRole('button', { name: 'Stop print', exact: true });
	await expect
		.element(stop)
		.toHaveAttribute('href', '/actions?intent=cancel&filename=part.gcode&runId=run-a');
	(stop.element() as HTMLAnchorElement).focus();
	await userEvent.keyboard(' ');
	const nozzle = screen.getByRole('checkbox', { name: 'Cool down nozzle' });
	await nozzle.click();
	await screen.getByRole('button', { name: 'Keep paused' }).click();
	await stop.click();
	await expect.element(nozzle).toBeChecked();
	await nozzle.click();
	await screen.rerender({ userId: 'another-operator' });
	await expect.element(screen.getByText(/The signed-in account changed/)).toBeVisible();
	await expect.element(nozzle).toBeChecked();
	await expect.element(nozzle).toBeDisabled();
	await expect
		.element(screen.getByRole('dialog').getByRole('button', { name: 'Stop print' }))
		.toBeDisabled();
	expect(submitStop).not.toHaveBeenCalled();
});
test('a disconnected printer keeps last known progress and a guide without implying live commands', async () => {
	const snapshot = printing();
	snapshot.mode = 'moonraker';
	snapshot.liveControls = true;
	snapshot.connection = 'reconnecting';
	snapshot.telemetryReady = false;
	const screen = await render(PrintNotice, {
		snapshot,
		role: 'owner',
		userId: 'owner',
		submitStop: vi.fn()
	});
	await expect.element(screen.getByText('Last known print', { exact: true })).toBeVisible();
	await expect.element(screen.getByText(/Waiting for the printer connection/)).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Filament guide →' }))
		.toHaveAttribute('href', '/filament');
	await expect.element(screen.getByText(/Change filament|min remaining/)).not.toBeInTheDocument();
	const stop = screen.getByRole('button', { name: 'Stop print' });
	await expect.element(stop).toHaveAttribute('aria-disabled', 'true');
	(stop.element() as HTMLAnchorElement).focus();
	await userEvent.keyboard(' ');
	await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
});
test('lost stop acknowledgement links its stable receipt without automatic resend', async () => {
	const snapshot = printing();
	const submitStop = vi.fn().mockRejectedValue(Error('Connection interrupted'));
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop
	});
	await screen.getByRole('button', { name: 'Stop print', exact: true }).click();
	await screen.getByRole('dialog').getByRole('button', { name: 'Stop print', exact: true }).click();
	await expect
		.element(screen.getByRole('dialog').getByRole('button', { name: 'Stop print', exact: true }))
		.toBeDisabled();
	const id = submitStop.mock.calls[0][0].id;
	await screen.getByRole('button', { name: 'Keep printing', exact: true }).click();
	await expect
		.element(screen.getByRole('link', { name: 'Restore print controls →' }))
		.toHaveAttribute('href', '/recovery');
	const receipt: ActionRecord = {
		id,
		label: 'Stop print',
		status: 'unknown',
		createdAt: Date.now(),
		message: 'Check printer'
	};
	await screen.rerender({ snapshot: { ...snapshot, actions: [receipt] } });
	await expect
		.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
		.toBeDisabled();
	expect(submitStop).toHaveBeenCalledOnce();
	await screen.rerender({ snapshot: { ...snapshot, actions: [{ ...receipt, status: 'failed' }] } });
	await expect
		.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
		.toBeEnabled();
	expect(submitStop).toHaveBeenCalledOnce();
});
test('filament guidance replaces resume and emergency recovery hides ordinary controls', async () => {
	const snapshot = printing();
	snapshot.job.state = 'paused';
	snapshot.filamentChange = {
		id: 'change',
		ownerId: 'owner',
		filename: snapshot.job.filename,
		runId: 'run-a',
		generation: 1,
		settingsRevision: 1,
		fingerprint: 'fixture',
		step: 0,
		stage: 'review',
		startedAt: 0,
		expiresAt: 1,
		message: 'private details'
	};
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'operator',
		submitStop: vi.fn()
	});
	await expect
		.element(screen.getByRole('link', { name: 'Continue filament change' }))
		.toHaveAttribute('href', '/filament');
	await expect
		.element(screen.getByRole('button', { name: 'Resume print' }))
		.not.toBeInTheDocument();
	await expect
		.element(screen.getByText('private details', { exact: true }))
		.not.toBeInTheDocument();
	await screen.rerender({
		snapshot: { ...snapshot, liveRecovery: { id: 'recovery', message: 'Review uncertain action' } }
	});
	await expect
		.element(screen.getByRole('button', { name: 'Stop print', exact: true }))
		.not.toBeInTheDocument();
	await expect.element(screen.getByRole('progressbar')).toBeVisible();
});

test('cold journal restoration retains a missing receipt and scopes it to the account', () => {
	const id = crypto.randomUUID();
	const first = createPrintActionJournal(() => window.localStorage);
	first.activate('account-a');
	first.begin('account-a', id, 'Pause print');
	const inFlight = createPrintActionJournal(() => window.localStorage);
	inFlight.activate('account-a');
	expect(inFlight.entries[0].status).toBe('queued');
	first.unknown('account-a', id);
	const restored = createPrintActionJournal(() => window.localStorage);
	restored.activate('account-b');
	expect(restored.entries).toEqual([]);
	restored.activate('account-a');
	expect(restored.entries[0].id).toBe(id);
	restored.observe('account-a', []);
	expect(restored.entries[0].id).toBe(id);
	restored.observe('account-a', [
		{ id, label: 'Pause print', status: 'unknown', createdAt: 0, message: null, reviewedAt: 1 }
	]);
	expect(restored.entries).toEqual([]);
});
test('explicit receipt reconciliation can close a never-accepted stop without resending', async () => {
	const snapshot = printing(),
		submitStop = vi.fn().mockRejectedValue(Error('Lost response'));
	let id = '';
	const reconcile = vi.fn().mockImplementation(async (receiptId: string) => ({
		id: receiptId,
		label: 'Printer request',
		status: 'failed',
		createdAt: Date.now(),
		message: 'ID closed'
	}));
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop,
		reconcile
	});
	await screen.getByRole('button', { name: 'Stop print', exact: true }).click();
	await screen.getByRole('dialog').getByRole('button', { name: 'Stop print', exact: true }).click();
	id = submitStop.mock.calls[0][0].id;
	await screen.getByRole('button', { name: 'Keep printing', exact: true }).click();
	await screen.getByRole('button', { name: 'Check submission outcome', exact: true }).click();
	await expect
		.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
		.toBeEnabled();
	expect(reconcile).toHaveBeenCalledWith(id, 'owner');
	expect(submitStop).toHaveBeenCalledOnce();
});

test('an in-flight stop retains its original account across account changes', async () => {
	let fail!: (error: Error) => void;
	const submitStop = vi.fn().mockImplementation(
		() =>
			new Promise((_resolve, reject) => {
				fail = reject;
			})
	);
	const snapshot = printing();
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop
	});
	await screen.getByRole('button', { name: 'Stop print', exact: true }).click();
	await screen.getByRole('dialog').getByRole('button', { name: 'Stop print', exact: true }).click();
	const id = submitStop.mock.calls[0][0].id;
	await screen.rerender({ userId: 'other', role: 'viewer' });
	fail(Error('Lost response'));
	await expect.element(screen.getByText(/The signed-in account changed/)).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Keep printing' })).toBeEnabled();
	await expect.element(screen.getByText('Lost response')).not.toBeInTheDocument();
	expect(printActionJournal.account).toBe('other');
	expect(printActionJournal.entries).toEqual([]);
	const restored = createPrintActionJournal(() => window.localStorage);
	restored.activate('owner');
	expect(restored.entries[0].id).toBe(id);
	expect(restored.entries[0].status).toBe('unknown');
});

test('unavailable persistent storage blocks submission before any request is sent', () => {
	const journal = createPrintActionJournal(() => window.localStorage);
	journal.activate('storage-test');
	vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
		throw new DOMException('Quota exceeded', 'QuotaExceededError');
	});
	expect(() => journal.begin('storage-test', crypto.randomUUID(), 'Pause print')).toThrow(
		/cannot retain/
	);
	expect(journal.ready).toBe(false);
});

test('receipt reconciliation remains available after the print ends', async () => {
	const id = crypto.randomUUID();
	printActionJournal.begin('owner', id, 'Stop print');
	printActionJournal.unknown('owner', id);
	const snapshot = printing();
	snapshot.job.state = 'complete';
	const reconcile = vi.fn().mockResolvedValue({
		id,
		label: 'Printer request',
		status: 'failed',
		createdAt: 1,
		message: 'Closed'
	});
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop: vi.fn(),
		reconcile
	});
	await expect
		.element(screen.getByRole('button', { name: 'Check submission outcome', exact: true }))
		.toBeVisible();
	await screen.getByRole('button', { name: 'Check submission outcome', exact: true }).click();
	await expect
		.element(screen.getByRole('region', { name: 'Print status' }))
		.not.toBeInTheDocument();
});
test('start submission retains its exact ID and prevents a new-ID retry after a lost response', async () => {
	const id = crypto.randomUUID(),
		send = vi.fn().mockRejectedValue(Error('Lost response'));
	await expect(
		submitTrackedPrintAction(
			'owner',
			{ id, command: { type: 'start', fileId: crypto.randomUUID() } },
			send
		)
	).rejects.toThrow(/Lost response/);
	const restored = createPrintActionJournal(() => window.localStorage);
	restored.activate('owner');
	expect(restored.entries[0].id).toBe(id);
	expect(restored.entries[0].label).toBe('Start print');
	await expect(
		submitTrackedPrintAction(
			'owner',
			{ id: crypto.randomUUID(), command: { type: 'start', fileId: crypto.randomUUID() } },
			send
		)
	).rejects.toThrow(/pending print action/);
	expect(send).toHaveBeenCalledOnce();
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ id, accountId: 'owner' }));
});

test.each([320, 601, 700, 800])(
	'paused live notice preserves readable details and reachable actions at %spx',
	async (width) => {
		await page.viewport(width, 900);
		try {
			const snapshot = printing();
			snapshot.mode = 'moonraker';
			snapshot.liveControls = true;
			snapshot.job.state = 'paused';
			const screen = await render(PrintNotice, {
				snapshot,
				userId: 'owner',
				role: 'owner',
				submitStop: vi.fn()
			});
			await expect
				.element(screen.getByRole('button', { name: 'Resume print', exact: true }))
				.toBeVisible();
			await expect.element(screen.getByText('Print paused', { exact: true })).toBeVisible();
			await expect
				.element(screen.getByText('Check the printer and messages before resuming.'))
				.toBeVisible();
			await expect.element(screen.getByText(/min remaining/)).not.toBeInTheDocument();
			await expect
				.element(screen.getByRole('link', { name: 'Change filament…', exact: true }))
				.toBeVisible();
			const details = document.querySelector<HTMLElement>('.workflow-notice .content')!;
			const notice = document.querySelector<HTMLElement>('.workflow-notice')!;
			expect(details.getBoundingClientRect().width).toBeGreaterThan(
				notice.getBoundingClientRect().width * 0.7
			);
			expect(details.getBoundingClientRect().height).toBeGreaterThan(30);
			const stop = screen
				.getByRole('button', { name: 'Stop print', exact: true })
				.element()
				.getBoundingClientRect();
			expect(stop.bottom).toBeLessThanOrEqual(notice.getBoundingClientRect().bottom);
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
		} finally {
			await page.viewport(1280, 720);
		}
	}
);

for (const fault of [
	{ klippy: 'shutdown' as const },
	{ storage: 'degraded' as const },
	{ configurationBusy: true }
]) {
	test(`backend faults remain visible during stream loss: ${JSON.stringify(fault)}`, async () => {
		const snapshot = { ...printing(), ...fault };
		const screen = await render(PrintNotice, {
			snapshot,
			role: 'owner',
			userId: 'owner',
			submitStop: vi.fn()
		});
		const reason = /shutdown|storage is recovering|configuration or calibration workflow/;
		expect(document.body.textContent).toMatch(reason);
		await screen.rerender({ available: false });
		expect(document.body.textContent).toMatch(reason);
		await expect.element(screen.getByText('Last known print', { exact: true })).toBeVisible();
		await expect.element(screen.getByText(/min remaining/)).not.toBeInTheDocument();
		await expect
			.element(screen.getByRole('button', { name: 'Pause print', exact: true }))
			.toBeDisabled();
	});
}

test('paused jobs retain progress and disable both actions when the browser disconnects', async () => {
	const snapshot = printing();
	snapshot.job.state = 'paused';
	const screen = await render(PrintNotice, {
		snapshot,
		userId: 'owner',
		role: 'owner',
		submitStop: vi.fn()
	});
	const resume = screen.getByRole('button', { name: 'Resume print' });
	const stop = screen.getByRole('button', { name: 'Stop print' });
	await expect.element(resume).toBeEnabled();
	await expect.element(stop).toHaveAttribute('aria-disabled', 'false');
	await screen.rerender({ available: false });
	await expect.element(resume).toBeDisabled();
	await expect.element(stop).toHaveAttribute('aria-disabled', 'true');
	await expect.element(screen.getByRole('progressbar')).toHaveAttribute('value', '42');
});
