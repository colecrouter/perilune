import { form } from '$app/server';
import { error } from '@sveltejs/kit';
import { parseActionForm } from '#lib/domain/action-form.js';
import type { ActionRequest } from '#lib/domain/printer.js';
import { formReceipt } from '#lib/server/form-receipt.js';
import { submitPrinterAction } from '#lib/server/printer-actions.js';
import { Operator } from '#lib/server/scopes.js';

/** Progressive counterpart of submitAction. Both enter the same process-owned queue. */
export const submitActionForm = form(
	'unchecked',
	Operator.handler(function* (data: Record<string, string>) {
		const { accountId } = data;
		if (typeof accountId !== 'string' || !accountId)
			error(403, 'Reload this page to confirm the signed-in account before submitting an action.');
		let request: ActionRequest;
		try {
			request = parseActionForm(data);
		} catch {
			error(400, 'Check the action fields. No action was submitted.');
		}
		return formReceipt('/actions', yield* submitPrinterAction(request, accountId));
	})
);
