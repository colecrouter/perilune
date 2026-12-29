import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { render } from 'vitest-browser-svelte';
import { printActionJournal } from '#lib/client/print-action-journal.svelte.js';
import HeaterControl from './HeaterControl.svelte';
import PrintJobActions from './PrintJobActions.svelte';
import { initialSnapshot } from '#lib/domain/printer.js';

// Kit decodes results only in a started app. The progressive smoke covers acceptance.
const refused = (status: number, message: string) =>
	Response.json({ type: 'error', error: { status, message } });
const send = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
	send.mockReset();
	vi.stubGlobal('fetch', send);
});
afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
	sessionStorage.clear();
});

const heater = () =>
	render(HeaterControl, {
		props: {
			heater: 'bed',
			current: 60,
			target: 60,
			pending: false,
			progressive: true,
			accountId: 'owner',
			onSet: async () => {}
		}
	});
const field = (name: string) =>
	document.querySelector<HTMLInputElement>(`form input[name^="${name}/"]`)!;

test('a pending submission blocks a duplicate and keeps a newer draft', async () => {
	const response = Promise.withResolvers<Response>();
	send.mockReturnValueOnce(response.promise);
	const screen = await heater();
	const target = screen.getByRole('spinbutton', { name: 'Bed target' });
	const set = screen.getByRole('button', { name: 'Set', exact: true });
	const id = field('id').value;
	await target.fill('65');
	await set.click();
	await expect.element(set).toBeDisabled();
	// Pressing Enter again cannot send a second request.
	set.element().closest('form')!.requestSubmit();
	await target.fill('70');
	response.resolve(refused(409, 'The printer is busy.'));
	await expect.element(screen.getByText('The printer is busy.')).toBeVisible();
	await expect.element(set).toBeEnabled();
	await expect.element(target).toHaveValue(70);
	expect(send).toHaveBeenCalledTimes(1);
	expect(send.mock.calls[0]![0]).toMatch(/\/submitActionForm$/);
	const body = await new Response(send.mock.calls[0]![1]!.body).text();
	for (const value of [id, 'owner', 'temperature', 'bed', '65']) expect(body).toContain(value);
});

test('an explicit rejection keeps the draft and allows a correction', async () => {
	send.mockResolvedValueOnce(refused(409, 'Wait for the pending action to finish.'));
	const screen = await heater();
	const target = screen.getByRole('spinbutton', { name: 'Bed target' });
	await target.fill('65');
	await screen.getByRole('button', { name: 'Set', exact: true }).click();
	await expect.element(screen.getByText('Wait for the pending action to finish.')).toBeVisible();
	await expect.element(target).toHaveValue(65);
	await expect.element(screen.getByRole('button', { name: 'Set', exact: true })).toBeEnabled();
});

test.each([
	['a lost reply', () => Promise.reject(new TypeError('Failed to fetch'))],
	['a server failure', async () => refused(500, 'Internal Error')]
])('%s locks the form and links to the original request', async (_label, reply) => {
	send.mockImplementationOnce(reply);
	const screen = await heater();
	const id = field('id').value;
	await screen.getByRole('spinbutton', { name: 'Bed target' }).fill('65');
	const set = screen.getByRole('button', { name: 'Set', exact: true });
	await set.click();
	await expect
		.element(screen.getByRole('link', { name: 'View action status' }))
		.toHaveAttribute('href', `/actions/${id}`);
	await expect.element(set).toBeDisabled();
	set.element().closest('form')!.requestSubmit();
	expect(field('id').value).toBe(id);
	expect(send).toHaveBeenCalledTimes(1);
});

test('only an uncertain print command stays in the recovery journal', async () => {
	const userId = crypto.randomUUID();
	printActionJournal.activate(userId);
	const snapshot = initialSnapshot();
	const screen = await render(PrintJobActions, { snapshot, userId });
	const pause = screen.getByRole('button', { name: 'Pause print' });
	send.mockResolvedValueOnce(refused(409, 'The active job changed.'));
	await pause.click();
	await expect.element(screen.getByText('The active job changed.')).toBeVisible();
	expect(printActionJournal.entries).toEqual([]);
	const id = field('id').value;
	send.mockRejectedValueOnce(new TypeError('Failed to fetch'));
	await pause.click();
	await expect.element(pause).toBeDisabled();
	expect(printActionJournal.entries).toMatchObject([{ id, status: 'unknown' }]);
});
