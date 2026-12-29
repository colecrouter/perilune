import { getRequestEvent } from '$app/server';
import { redirect } from '@sveltejs/kit';
import type { ActionRecord } from '#lib/domain/printer.js';

/** An enhanced form keeps its page. A plain HTML form continues to the durable receipt. */
export function formReceipt(base: '/actions' | '/safety', receipt: ActionRecord) {
	if (!getRequestEvent().isRemoteRequest) redirect(303, `${base}/${receipt.id}`);
	return { receipt };
}
