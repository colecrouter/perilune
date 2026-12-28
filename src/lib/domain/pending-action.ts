import type { PrinterSnapshot } from './printer.js';

/** Viewers receive only the flag. Operators can also see which receipt is pending. */
export const actionPending = (state: Pick<PrinterSnapshot, 'actions' | 'actionPending'>): boolean =>
	Boolean(state.actionPending) ||
	state.actions.some((action) => action.status === 'queued' || action.status === 'sending');
