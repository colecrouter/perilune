import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { Effect, Schema } from 'effect';
import { ActionRequest, FailureNoticeAcknowledgement } from '#lib/domain/printer.js';
import {
	dashboardUpdates,
	printerUpdates,
	Authenticated,
	Operator,
	Owner
} from '#lib/server/scopes.js';
import { OperatorAccess, OwnerAccess } from '#lib/server/authority.js';
import { Controls, Observation } from '#lib/server/capabilities.js';
import { LiveActionService } from '#lib/server/live-action-service.js';
import { submitPrinterAction } from '#lib/server/printer-actions.js';
import { conflict } from '#lib/server/operation-result.js';

export const getPrinter = query.live(printerUpdates);
export const getDashboard = query.live(dashboardUpdates);
export const getTemperatureHistory = query(
	Authenticated.handler(function* () {
		return yield* (yield* Observation).history;
	})
);

const accountId = Schema.String.check(Schema.isMaxLength(256));
const actionSubmission = Schema.Struct({ ...ActionRequest.fields, accountId });
export const submitAction = command(
	Schema.toStandardSchemaV1(actionSubmission),
	Operator.handler(function* ({ id, command, accountId }: typeof actionSubmission.Type) {
		return yield* submitPrinterAction({ id, command }, accountId);
	})
);
export const setSimulatorConnection = command(
	Schema.toStandardSchemaV1(Schema.Boolean),
	Operator.handler(function* (connected: boolean) {
		yield* (yield* Controls).setConnection(connected);
	})
);
export const resetSimulator = command(
	Operator.handler(function* () {
		yield* (yield* Controls).reset;
	})
);

const recovery = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	confirmed: Schema.Literal(true),
	pausedJob: Schema.optional(Schema.Struct({ filename: Schema.String, runId: Schema.String }))
});
export const recoverLiveAction = command(
	Schema.toStandardSchemaV1(recovery),
	Owner.handler(function* ({ id, pausedJob }: typeof recovery.Type) {
		const { actor } = yield* OwnerAccess;
		yield* (yield* LiveActionService).recover(id, actor, pausedJob).pipe(conflict);
	})
);

/** Explicit reconciliation closes an unaccepted ID without replaying an action. */
const reconciliation = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	accountId
});
export const reconcilePrinterAction = command(
	Schema.toStandardSchemaV1(reconciliation),
	Operator.handler(function* ({ id, accountId }: typeof reconciliation.Type) {
		const { actor } = yield* OperatorAccess;
		if (accountId !== actor.id)
			error(403, 'The signed-in account changed. Review this receipt in its original account.');
		const receipt = yield* (yield* Controls).reconcile(id).pipe(Effect.orDie);
		if (!receipt) error(404, 'Receipt not found.');
		return receipt;
	})
);

export const dismissFailureNotices = command(
	Schema.toStandardSchemaV1(FailureNoticeAcknowledgement),
	Authenticated.handler(function* (ids: typeof FailureNoticeAcknowledgement.Type) {
		return yield* (yield* Observation).dismiss(ids);
	})
);
