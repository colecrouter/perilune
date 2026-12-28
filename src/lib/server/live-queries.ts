import { getRequestEvent } from '$app/server';
import { Effect, Stream, SubscriptionRef, type ManagedRuntime } from 'effect';
import { identityFor } from './authority.js';
import type { SqlClient } from 'effect/sql/SqlClient';
import type { AuthService, Identity } from './auth/service.js';
import { CameraService } from './camera.js';
import { ConsoleService } from './console-service.js';
import { PrinterService } from './printer-service.js';
import { printerView } from './failure-notices.js';

type Sources = PrinterService | CameraService | ConsoleService | SqlClient;

export function liveQueries(
	application: Pick<ManagedRuntime.ManagedRuntime<Sources, unknown>, 'runPromise'>,
	shutdown: AbortSignal,
	authService: AuthService | undefined
) {
	/** Kit finishes the request before iteration ends. These leases belong to the
	 * subscription, while the underlying services belong to the process. */
	function subscription<A>(
		role: 'operator' | 'viewer',
		source: (identity: Identity) => Promise<Stream.Stream<A>>
	) {
		return async function* () {
			const event = getRequestEvent();
			const identity = identityFor(event, authService, role);
			const lease = authService!.watch(identity);
			const signal = AbortSignal.any([event.request.signal, shutdown, lease.signal]);
			try {
				const stream = await source(identity);
				if (signal.aborted) return;
				const iterator = Stream.toAsyncIterable(stream)[Symbol.asyncIterator]();
				const abort = () => {
					void iterator.return?.();
				};
				signal.addEventListener('abort', abort, { once: true });
				try {
					while (!signal.aborted) {
						const next = await iterator.next();
						if (next.done || signal.aborted) break;
						yield next.value;
					}
				} finally {
					signal.removeEventListener('abort', abort);
					await iterator.return?.();
				}
			} finally {
				lease.release();
			}
		};
	}

	const printerUpdates = subscription('viewer', async ({ user }) => {
		const printer = await application.runPromise(PrinterService);
		return SubscriptionRef.changes(printer.state).pipe(
			Stream.mapEffect((value) =>
				Effect.promise(() => application.runPromise(printerView(value, user)))
			)
		);
	});

	const dashboardUpdates = subscription('viewer', async ({ user }) => {
		const printer = await application.runPromise(PrinterService);
		const camera = await application.runPromise(CameraService);
		return Stream.merge(
			SubscriptionRef.changes(printer.state),
			SubscriptionRef.changes(camera.state)
		).pipe(
			Stream.mapEffect(() =>
				Effect.all({
					printer: SubscriptionRef.get(printer.state).pipe(
						Effect.flatMap((value) =>
							Effect.promise(() => application.runPromise(printerView(value, user)))
						)
					),
					camera: SubscriptionRef.get(camera.state)
				})
			)
		);
	});

	const consoleUpdates = subscription('operator', async (identity) => {
		const service = await application.runPromise(ConsoleService);
		const actor = { id: identity.user.id, authorized: () => Boolean(authService!.valid(identity)) };
		return SubscriptionRef.changes(service.state).pipe(
			Stream.mapEffect((value) =>
				service.pins(actor).pipe(
					Effect.orDie,
					Effect.map((pins) => ({ ...value, pins }))
				)
			)
		);
	});

	return { printerUpdates, dashboardUpdates, consoleUpdates };
}
