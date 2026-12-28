import { isHttpError } from '@sveltejs/kit';
import type { ActionRequest, ActionRecord } from '#lib/domain/printer.js';
import { printActionJournal } from './print-action-journal.svelte.js';
/** Persist before transport; never replay a physical command to resolve uncertainty. */
export async function submitTrackedPrintAction<T extends ActionRecord | string>(
	account: string,
	request: ActionRequest,
	send: (request: ActionRequest & { accountId: string }) => Promise<T>
): Promise<T> {
	const submission = { ...request, accountId: account };
	if (!['start', 'pause', 'resume', 'cancel'].includes(request.command.type))
		return send(submission);
	const label =
		request.command.type === 'start'
			? 'Start print'
			: request.command.type === 'pause'
				? 'Pause print'
				: request.command.type === 'resume'
					? 'Resume print'
					: 'Stop print';
	printActionJournal.begin(account, request.id, label);
	try {
		const result = await send(submission);
		if (result && typeof result === 'object' && 'status' in result)
			printActionJournal.observe(account, [result]);
		return result;
	} catch (error) {
		if (!isHttpError(error) || error.status >= 500) printActionJournal.unknown(account, request.id);
		else printActionJournal.reject(account, request.id);
		throw error;
	}
}
