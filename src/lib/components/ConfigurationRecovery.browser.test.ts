vi.mock('../../routes/configuration/configuration.remote.js', () => ({
	acceptExternalConfiguration: vi.fn(),
	getConfigurationDocument: vi.fn(),
	getConfigurationRecovery: () => {
		const result = fetch('/recovery-fixture').then((r) => r.json());
		return Object.assign(result, { refresh: async () => {} });
	},
	applyConfiguration: async (body: Record<string, unknown>) => {
		const response = await fetch('/recovery-fixture', {
			method: 'POST',
			body: JSON.stringify(body)
		});
		if (!response.ok) throw Error('Recovery request failed.');
		return response.json();
	},
	getConfigurationSnapshot: async () => ''
}));
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { page } from 'vite-plus/test/browser';
import { render } from 'vitest-browser-svelte';
import ConfigurationRecovery from './ConfigurationRecovery.svelte';
import ConfigurationRecoveryPanel from './ConfigurationRecoveryPanel.svelte';
import { snapshotExport } from '#lib/client/configuration-snapshot.js';
import { recoveryScenario, startupDiagnostic } from '../../../stories/fixtures/klipper.js';
import '#lib/styles.css';

const callbacks = () => ({
	onReadCurrent: vi.fn(async (path: string) => ({
		path,
		source: 'moonraker' as const,
		version: 'reviewed-version',
		text: '# manual repair',
		backups: [],
		updatedAt: 1
	})),
	onAcceptExternal: vi.fn(async (_version: string) => {}),
	onRestore: vi.fn(async () => {}),
	onCheck: vi.fn(async () => {}),
	onDownload: vi.fn(async () => {})
});

afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(1280, 720);
});

test.each(['previous-file', 'submitted-file'] as const)(
	'keeps regular writes disabled while a %s repair still needs review',
	async (outcomeReason) => {
		const pending = recoveryScenario('error');
		pending.application!.outcomeReason = outcomeReason;
		pending.application!.diagnostic = null;
		pending.application!.writeVerified = outcomeReason === 'submitted-file';
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json(pending))
		);
		const onEnabled = vi.fn();
		const onDiscardEnabled = vi.fn();
		const screen = await render(ConfigurationRecovery, { onEnabled, onDiscardEnabled });
		await expect.element(screen.getByRole('button', { name: 'Review current file' })).toBeVisible();
		await screen.getByText('Saved files & recovery', { exact: true }).click();
		const restore = screen.getByRole('button', { name: 'Revert changes and restart' });
		if (outcomeReason === 'previous-file') await expect.element(restore).not.toBeInTheDocument();
		else await expect.element(restore).toBeDisabled();
		expect(onEnabled).toHaveBeenLastCalledWith(false);
		expect(onDiscardEnabled).toHaveBeenLastCalledWith(false);
		screen.component.showApplication({
			...pending.application!,
			phase: 'reviewed',
			writeVerified: false
		});
		await expect
			.element(screen.getByRole('heading', { name: 'External repair reviewed' }))
			.toBeVisible();
		expect(onEnabled).toHaveBeenLastCalledWith(true);
	}
);

test('an expired operation needs a fresh request, with no recovery lock or printer check', async () => {
	const expired = recoveryScenario('error');
	Object.assign(expired.application!, {
		diagnostic: null,
		outcomeReason: 'not-dispatched',
		writeVerified: false,
		message: 'This operation expired before dispatch. Review a fresh request.'
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json(expired))
	);
	const onEnabled = vi.fn();
	const screen = await render(ConfigurationRecovery, { onEnabled });
	await expect
		.element(screen.getByRole('heading', { name: 'Configuration change wasn’t sent' }))
		.toBeVisible();
	await expect.element(screen.getByText(/expired before dispatch/)).toBeVisible();
	await expect
		.element(screen.getByRole('button', { name: 'Check printer and saved settings' }))
		.not.toBeInTheDocument();
	expect(onEnabled).toHaveBeenLastCalledWith(true);
});

test('recovery explains the startup error before technical details and requires consent for one restore', async () => {
	const failed = recoveryScenario('error');
	const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
		Response.json(
			init?.method === 'POST'
				? { ...recoveryScenario('queued').application, id: 'restore', mode: 'revert' }
				: failed
		)
	);
	vi.stubGlobal('fetch', fetcher);
	const onEnabled = vi.fn();
	const screen = await render(ConfigurationRecovery, { onEnabled });
	await expect
		.element(screen.getByRole('heading', { name: 'Klipper couldn’t start' }))
		.toBeVisible();
	await expect
		.element(screen.getByText(startupDiagnostic.split('\n')[0]!, { exact: true }))
		.toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Open printer.cfg in the editor' }))
		.toHaveAttribute('href', '/configuration?file=printer.cfg#configuration-editor');
	expect(onEnabled).toHaveBeenLastCalledWith(false);
	const restore = screen.getByRole('button', { name: 'Revert changes and restart' });
	await expect.element(restore).toBeDisabled();
	await screen.getByRole('checkbox').click();
	await restore.click();
	const submissions = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
	expect(submissions).toHaveLength(1);
	expect(JSON.parse(submissions[0]![1]!.body as string)).toMatchObject({
		action: 'revert',
		revertOf: failed.application!.id,
		confirmedRestart: true
	});
	await expect
		.element(screen.getByRole('heading', { name: 'Restoring configuration' }))
		.toBeVisible();
	await expect.element(restore).not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('region', { name: 'Configuration recovery' }))
		.toHaveFocus();
});

test.each([320, 390, 1440])(
	'long diagnostics wrap without obscuring recovery actions at %spx',
	async (width) => {
		await page.viewport(width, 800);
		const recovery = recoveryScenario('error');
		recovery.application!.diagnostic = startupDiagnostic + 'x'.repeat(2000);
		const screen = await render(ConfigurationRecoveryPanel, { recovery, ...callbacks() });
		await document.fonts.ready;
		const restore = screen.getByRole('button', { name: 'Revert changes and restart' });
		const top = () => restore.element().getBoundingClientRect().top + window.scrollY;
		const initial = top();
		expect(restore.element().getBoundingClientRect().bottom).toBeLessThan(400);
		await screen.getByText('Full Klipper diagnostic').click();
		const diagnostic = screen.getByRole('region', { name: 'Klipper startup diagnostic' });
		await expect.element(diagnostic).toBeVisible();
		expect(diagnostic.element().textContent).toBe(recovery.application!.diagnostic);
		expect(diagnostic.element().scrollWidth).toBe(diagnostic.element().clientWidth);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
		expect(top()).toBe(initial);
	}
);

test('unknown outcomes offer checking and exports even when the uploaded bytes had been verified', async () => {
	const recovery = recoveryScenario('unknown');
	recovery.application!.writeVerified = true;
	const calls = callbacks();
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...calls });
	await expect
		.element(screen.getByRole('button', { name: 'Revert changes and restart' }))
		.not.toBeInTheDocument();
	await screen.getByRole('button', { name: 'Check printer and saved settings' }).click();
	expect(calls.onCheck).toHaveBeenCalledOnce();
	await screen.getByText('Saved files & recovery').click();
	await screen.getByRole('button', { name: 'Export previous file' }).click();
	expect(calls.onDownload).toHaveBeenCalledWith('before');
	await screen.rerender({ recovery: structuredClone(recovery) });
	await screen.getByRole('button', { name: 'Export reviewed file' }).click();
	expect(calls.onDownload).toHaveBeenCalledWith('after');
	expect(calls.onRestore).not.toHaveBeenCalled();
});

test('confirmation survives routine polling but never carries to another snapshot or across an outage', async () => {
	const recovery = recoveryScenario('error');
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...callbacks() });
	const check = screen.getByRole('checkbox');
	const restore = screen.getByRole('button', { name: 'Revert changes and restart' });
	await check.click();
	await screen.rerender({ recovery: structuredClone(recovery) });
	await expect.element(restore).toBeEnabled();
	await screen.rerender({
		recovery: { ...recovery, application: { ...recovery.application!, id: 'different' } }
	});
	await expect.element(check).not.toBeChecked();
	await expect.element(restore).toBeDisabled();
	await check.click();
	await screen.rerender({ networkFailure: 'Reconnect first.' });
	await expect.element(restore).not.toBeInTheDocument();
	await screen.rerender({ networkFailure: '' });
	await expect.element(check).not.toBeChecked();
	await expect.element(restore).toBeDisabled();
});

test('applied recovery requires fresh confirmation after closing its disclosure or returning to the editor', async () => {
	const recovery = recoveryScenario('ready');
	const calls = callbacks();
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...calls });
	const disclosure = screen.getByText('Saved files & recovery');
	const check = screen.getByRole('checkbox');
	const restore = screen.getByRole('button', { name: 'Revert changes and restart' });
	await disclosure.click();
	await check.click();
	await screen.rerender({ recovery: structuredClone(recovery) });
	await expect.element(restore).toBeEnabled();
	const armedButton = restore.element();
	await disclosure.click();
	await expect.element(armedButton).not.toBeVisible();
	await disclosure.click();
	await expect.element(check).not.toBeChecked();
	await expect.element(restore).toBeDisabled();

	const draft = document.createElement('textarea');
	screen.container.append(draft);
	try {
		await check.click();
		draft.focus();
		await screen.rerender({ recovery: structuredClone(recovery) });
		await expect.element(check).not.toBeChecked();
		await expect.element(restore).toBeDisabled();
		expect(calls.onRestore).not.toHaveBeenCalled();
	} finally {
		draft.remove();
	}
});

test('manual refresh announces progress through an ongoing poll and reports a failed retry', async () => {
	const request = Promise.withResolvers<Response>();
	const fetcher = vi
		.fn()
		.mockRejectedValueOnce(new TypeError('offline'))
		.mockReturnValueOnce(request.promise)
		.mockRejectedValue(new TypeError('still offline'));
	vi.stubGlobal('fetch', fetcher);
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	try {
		const screen = await render(ConfigurationRecovery);
		const retry = screen.getByRole('button', { name: 'Refresh recovery status' });
		const status = screen.getByRole('status');
		await expect.element(retry).toBeEnabled();
		expect(status.element().textContent?.trim()).toBe('');
		vi.advanceTimersByTime(3000);
		expect(fetcher).toHaveBeenCalledTimes(2);
		await retry.click();
		await expect.element(retry).toBeDisabled();
		await expect.element(status).toHaveTextContent('Checking for the latest recovery status…');
		expect(fetcher).toHaveBeenCalledTimes(2);

		request.reject(new TypeError('still offline'));
		await expect
			.poll(() => status.element().textContent?.trim())
			.toBe('Recovery status is still unavailable. Try again after reconnecting.');
		await expect.element(retry).toBeEnabled();
		fetcher.mockResolvedValueOnce(Response.json(recoveryScenario('ready')));
		await retry.click();
		await expect
			.element(screen.getByRole('heading', { name: 'Configuration applied' }))
			.toBeVisible();
		await expect.element(status).not.toBeInTheDocument();
		await screen.unmount();
	} finally {
		vi.useRealTimers();
	}
});

test('verified startup keeps optional restore behind a disclosure and cannot be rechecked or reversed twice', async () => {
	const recovery = recoveryScenario('ready');
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...callbacks() });
	await expect
		.element(screen.getByRole('heading', { name: 'Configuration applied' }))
		.toBeVisible();
	await screen.getByText('Saved files & recovery').click();
	await expect
		.element(screen.getByRole('button', { name: 'Check printer and saved settings' }))
		.not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('button', { name: 'Revert changes and restart' }))
		.toBeDisabled();
	await expect.element(screen.getByRole('button', { name: 'Export reviewed file' })).toBeVisible();
	await screen.rerender({
		recovery: { ...recovery, application: { ...recovery.application!, mode: 'revert' } }
	});
	await expect
		.element(screen.getByRole('heading', { name: 'Configuration restored' }))
		.toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Back to Overview' }))
		.toHaveAttribute('href', '/');
	await expect.element(screen.getByRole('checkbox')).not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('button', { name: 'Export pre-restore file' }))
		.toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Export restored file' })).toBeVisible();
	await expect
		.element(screen.getByRole('button', { name: 'Export previous file' }))
		.not.toBeInTheDocument();
});

test.each(['queued', 'writing', 'restarting', 'unknown', 'error'] as const)(
	'a %s restore labels its intended file as a target until startup succeeds',
	async (phase) => {
		const recovery = recoveryScenario(phase);
		const record = recovery.application!;
		record.mode = 'revert';
		const calls = callbacks();
		const screen = await render(ConfigurationRecoveryPanel, { recovery, ...calls });
		await screen.getByText('Saved files & recovery').click();
		await screen.getByRole('button', { name: 'Export pre-restore file' }).click();
		expect(calls.onDownload).toHaveBeenLastCalledWith('before');
		await screen.getByRole('button', { name: 'Export restore target' }).click();
		expect(calls.onDownload).toHaveBeenLastCalledWith('after');
		expect(snapshotExport(record, 'after').filename).toBe('configuration-restore-target.cfg');
		await expect
			.element(screen.getByRole('button', { name: 'Export restored file' }))
			.not.toBeInTheDocument();
	}
);

test('the owner dashboard leads directly to recovery without exposing diagnostics or source', async () => {
	const screen = await render(ConfigurationRecoveryPanel, {
		recovery: recoveryScenario('error'),
		compact: true,
		...callbacks()
	});
	await expect
		.element(screen.getByRole('link', { name: 'Open configuration recovery →' }))
		.toHaveAttribute('href', '/configuration#configuration-recovery');
	expect(screen.container.textContent).not.toContain('printer.cfg');
	expect(screen.container.textContent).not.toContain(startupDiagnostic.split('\n')[0]);
	await screen.rerender({ recovery: recoveryScenario('ready') });
	await expect
		.element(screen.getByRole('region', { name: 'Configuration recovery' }))
		.not.toBeInTheDocument();
});

test('when a restore response is lost, read the accepted operation without replay or a stale error', async () => {
	let current = recoveryScenario('error');
	const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
		if (init?.method === 'POST') {
			const { id } = JSON.parse(init.body as string);
			current = {
				...current,
				application: {
					...current.application!,
					id,
					mode: 'revert',
					phase: 'restarting',
					diagnostic: null
				}
			};
			throw new TypeError('fetch failed');
		}
		return Response.json(current);
	});
	vi.stubGlobal('fetch', fetcher);
	const screen = await render(ConfigurationRecovery);
	await screen.getByRole('checkbox').click();
	await screen.getByRole('button', { name: 'Revert changes and restart' }).click();
	await expect.element(screen.getByRole('heading', { name: 'Restarting Klipper' })).toBeVisible();
	await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
	expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

test('unknown results show a safe next step, preserve transport details, and surface external changes', async () => {
	const recovery = recoveryScenario('unknown');
	recovery.application!.message = 'fetch failed';
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...callbacks() });
	await expect
		.element(screen.getByText('Check the printer and saved file before trying again.'))
		.toBeVisible();
	await expect.element(screen.getByText('fetch failed')).not.toBeVisible();
	await screen.getByText('Saved files & recovery').click();
	await expect.element(screen.getByText('fetch failed')).toBeVisible();
	await screen.getByText('Saved files & recovery').click();
	await screen.rerender({
		recovery: {
			...recovery,
			application: { ...recovery.application!, outcomeReason: 'external-edit' }
		}
	});
	await expect
		.element(screen.getByText(/The saved file differs from both snapshots/))
		.toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Export previous file' })).toBeVisible();
	await expect.element(screen.getByRole('checkbox')).not.toBeInTheDocument();
});

test('an older poll cannot overwrite a newly submitted restore or resurrect its confirmation', async () => {
	const { promise, resolve } = Promise.withResolvers<Response>();
	const failed = recoveryScenario('error');
	const fetcher = vi.fn().mockResolvedValueOnce(Response.json(failed)).mockReturnValueOnce(promise);
	vi.stubGlobal('fetch', fetcher);
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	try {
		const screen = await render(ConfigurationRecovery);
		await screen.getByRole('checkbox').click();
		vi.advanceTimersByTime(3000);
		expect(fetcher).toHaveBeenCalledTimes(2);
		screen.component.showApplication({
			...recoveryScenario('queued').application!,
			mode: 'revert',
			id: 'restore'
		});
		resolve(Response.json(failed));
		await vi.advanceTimersByTimeAsync(0);
		await expect
			.element(screen.getByRole('heading', { name: 'Restoring configuration' }))
			.toBeVisible();
		await expect.element(screen.getByRole('checkbox')).not.toBeInTheDocument();
		await screen.unmount();
	} finally {
		vi.useRealTimers();
	}
});

test('external repair review is bound to a single recovery revision and clears after an outage', async () => {
	await page.viewport(320, 800);
	const recovery = recoveryScenario('unknown');
	recovery.application!.outcomeReason = 'external-edit';
	const calls = callbacks();
	const screen = await render(ConfigurationRecoveryPanel, { recovery, ...calls });
	const open = screen.getByRole('button', { name: 'Review current file' });
	const finish = screen.getByRole('button', { name: 'Finish recovery' });
	const confirm = screen.getByRole('checkbox', { name: /I reviewed this file/ });
	await open.click();
	await expect.element(finish).toBeDisabled();
	await expect
		.element(screen.getByRole('region', { name: 'Current saved file' }))
		.toHaveTextContent('# manual repair');
	await confirm.click();
	await expect.element(finish).toBeEnabled();
	await screen.rerender({ networkFailure: 'Connection lost' });
	await screen.rerender({ networkFailure: '' });
	await expect.element(open).toBeVisible();
	await open.click();
	await expect.element(confirm).not.toBeChecked();
	await confirm.click();
	const newer = structuredClone(recovery);
	newer.application!.updatedAt++;
	await screen.rerender({ recovery: newer });
	await expect.element(finish).not.toBeInTheDocument();
	await open.click();
	await confirm.click();
	await finish.click();
	expect(calls.onAcceptExternal).toHaveBeenCalledExactlyOnceWith('reviewed-version');
	expect(calls.onRestore).not.toHaveBeenCalled();
});
