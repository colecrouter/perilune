import { Effect, Layer } from 'effect';
import { expect, it, vi } from 'vite-plus/test';
import type { ActionRequest } from '#lib/domain/printer.js';
import { OperatorAccess } from './authority.js';
import { Controls } from './capabilities.js';
import { submitPrinterAction } from './printer-actions.js';

it('admits commands only for the rendered account', async () => {
	const request: ActionRequest = {
		id: crypto.randomUUID(),
		command: { type: 'home', axes: 'all' }
	};
	const receipt = {
		id: request.id,
		label: 'Home all',
		status: 'queued' as const,
		createdAt: 1,
		message: null
	};
	const submit = vi.fn(() => Effect.succeed(receipt));
	const services = Layer.merge(
		Layer.succeed(OperatorAccess, {
			actor: { id: 'operator', name: 'Operator', role: 'operator', authorized: () => true },
			disconnect: vi.fn()
		}),
		Layer.mock(Controls, { submit })
	);
	const run = (accountId: string) =>
		Effect.runPromise(submitPrinterAction(request, accountId).pipe(Effect.provide(services)));

	await expect(run('owner')).rejects.toMatchObject({
		status: 403,
		body: { message: expect.stringContaining('The signed-in account changed.') }
	});
	await expect(run('')).rejects.toMatchObject({ status: 403 });
	expect(submit).not.toHaveBeenCalled();
	await expect(run('operator')).resolves.toEqual(receipt);
	expect(submit.mock.calls).toEqual([[request]]);
});
