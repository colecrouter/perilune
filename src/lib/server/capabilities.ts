import { Context, Effect, SubscriptionRef } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { acknowledgeFailures, printerView } from './failure-notices.js';
import { reconcilePrinterSubmission } from './printer-action-reconciliation.js';
import { ActionStore } from './action-store.js';
import { PrinterService } from './printer-service.js';
import { LiveActionService } from './live-action-service.js';
import { LiveMeshService } from './live-mesh-service.js';
import { FilamentChangeStore } from './filament-change-settings.js';
import { CameraService } from './camera.js';
import { MoonrakerService, type MoonrakerSnapshot } from './moonraker.js';
import { SafetyService } from './safety-service.js';
import { JobService } from './job-service.js';
import type { ActionRequest } from '#lib/domain/printer.js';
import { OperatorAccess, Session, UploadAuthorization } from './authority.js';
import { ConsoleService } from './console-service.js';
import { PreferenceService } from './preference-service.js';
import { NotificationService } from './notification-service.js';
import type { PreferencePatch } from '#lib/domain/preferences.js';
import { discoverCameraInputs } from './camera-input.js';

const asOperator = <A, E>(
	run: (actor: OperatorAccess['Service']['actor']) => Effect.Effect<A, E>
) => Effect.flatMap(OperatorAccess, ({ actor }) => run(actor));
const asUser = <A, E>(run: (user: Session['Service']['identity']['user']) => Effect.Effect<A, E>) =>
	Effect.flatMap(Session, ({ identity }) => run(identity.user));

// The projections expose operations, never mutable refs, raw SQL or the service registry.
export const observation = Effect.gen(function* () {
	const printer = yield* PrinterService;
	const camera = yield* CameraService;
	const sql = yield* SqlClient;
	const snapshot = SubscriptionRef.get(printer.state);
	const personalized = (user: { id: string; role: string }) =>
		snapshot.pipe(
			Effect.flatMap((value) => printerView(value, user)),
			Effect.provideService(SqlClient, sql),
			Effect.orDie
		);
	return {
		personalized: asUser(personalized),
		mode: snapshot.pipe(Effect.map(({ mode }) => mode)),
		history: SubscriptionRef.get(printer.temperatureHistory),
		camera: SubscriptionRef.get(camera.state),
		proxy: camera.proxy,
		dismiss: (ids: readonly string[]) =>
			asUser((user) =>
				Effect.gen(function* () {
					yield* acknowledgeFailures(yield* snapshot, user.id, ids).pipe(
						Effect.provideService(SqlClient, sql),
						Effect.orDie
					);
					// Wake live readers. Acknowledging a notice cannot change a printer command.
					yield* SubscriptionRef.update(printer.state, (s) => ({ ...s, revision: s.revision + 1 }));
					return yield* personalized(user);
				})
			)
	};
});
export class Observation extends Context.Service<Observation, Effect.Success<typeof observation>>()(
	'perilune/Observation'
) {}

export const controls = Effect.gen(function* () {
	const printer = yield* PrinterService;
	const live = yield* LiveActionService;
	const mesh = yield* LiveMeshService;
	const store = yield* ActionStore;
	const filament = yield* FilamentChangeStore;
	const safety = yield* SafetyService;
	return {
		safetyReceipt: (id: string) => asOperator((actor) => safety.receipt(id, actor)),
		emergency: (id: string) =>
			asOperator((actor) =>
				safety.submit({ id, confirmed: true, operation: { type: 'emergency' } }, actor)
			),
		setConnection: printer.setConnection,
		reset: printer.reset,
		submit: (request: ActionRequest) =>
			asOperator((actor) =>
				Effect.gen(function* () {
					const snapshot = yield* SubscriptionRef.get(printer.state);
					if (snapshot.mode !== 'moonraker') return yield* printer.submit(request, actor);
					return yield* (request.command.type.startsWith('meshProbe') ? mesh : live).submit(
						request,
						actor
					);
				})
			),
		reconcile: (id: string) =>
			asOperator((actor) =>
				reconcilePrinterSubmission(id, actor.id).pipe(Effect.provideService(ActionStore, store))
			),
		find: (id: string) =>
			asOperator((actor) =>
				store
					.find(id)
					.pipe(Effect.map((found) => (found?.actorId === actor.id ? found.action : null)))
			),
		jobFile: store.jobFile,
		filament: filament.get
	};
});
export class Controls extends Context.Service<Controls, Effect.Success<typeof controls>>()(
	'perilune/Controls'
) {}

const projectTelemetry = <A>(project: (snapshot: MoonrakerSnapshot | null) => A) =>
	Effect.gen(function* () {
		const moonraker = yield* Effect.serviceOption(MoonrakerService);
		return moonraker._tag === 'Some'
			? SubscriptionRef.get(moonraker.value.state).pipe(Effect.map(project))
			: Effect.succeed(project(null));
	});

export const filamentDiscovery = projectTelemetry((snapshot) => {
	const ready =
		snapshot?.connection === 'connected' && snapshot.klippy === 'ready' && snapshot.telemetryReady;
	return { ready, capability: ready ? (snapshot.filamentChange ?? null) : null };
});
export class FilamentDiscovery extends Context.Service<
	FilamentDiscovery,
	Effect.Success<typeof filamentDiscovery>
>()('perilune/FilamentDiscovery') {}
export const cameraDiscovery = projectTelemetry((snapshot) =>
	snapshot ? discoverCameraInputs(snapshot.webcams, process.env.PERILUNE_PRINTER_WEB_ORIGIN) : []
);
export class CameraDiscovery extends Context.Service<
	CameraDiscovery,
	Effect.Success<typeof cameraDiscovery>
>()('perilune/CameraDiscovery') {}

export const consoleCommands = Effect.gen(function* () {
	const service = yield* ConsoleService;
	return {
		submit: (id: string, script: string) =>
			asOperator((actor) => service.submit(id, script, actor)),
		find: (id: string) => asOperator((actor) => service.find(id, actor)),
		pin: (name: string, pinned: boolean) => asOperator((actor) => service.pin(name, pinned, actor))
	};
});
export class ConsoleCommands extends Context.Service<
	ConsoleCommands,
	Effect.Success<typeof consoleCommands>
>()('perilune/ConsoleCommands') {}

// Account identifiers come from the validated session, never a route parameter.
export const personalSettings = Effect.gen(function* () {
	const preferences = yield* PreferenceService;
	const notifications = yield* NotificationService;
	return {
		preferences: asUser((user) => preferences.get(user.id)),
		patch: (input: PreferencePatch) => asUser((user) => preferences.patch(user.id, input)),
		publicKey: notifications.publicKey,
		manage: (input: Record<string, unknown>) =>
			asUser((user) => notifications.manage({ id: user.id, epoch: user.authVersion }, input)),
		image: (image: string) =>
			asUser((user) => notifications.image({ id: user.id, epoch: user.authVersion }, image))
	};
});
export class PersonalSettings extends Context.Service<
	PersonalSettings,
	Effect.Success<typeof personalSettings>
>()('perilune/PersonalSettings') {}

export const catalog = Effect.gen(function* () {
	const jobs = yield* JobService;
	return {
		state: SubscriptionRef.get(jobs.state),
		inspect: jobs.inspect,
		thumbnail: jobs.thumbnail
	};
});
export class Catalog extends Context.Service<Catalog, Effect.Success<typeof catalog>>()(
	'perilune/Catalog'
) {}

export const manageJobs = Effect.gen(function* () {
	const { refresh, repeatFileId, remove, issueKey, revokeKey, keys } = yield* JobService;
	return {
		refresh,
		repeatFileId,
		remove: (id: string) => asOperator((actor) => remove(id, Effect.sync(actor.authorized))),
		keys: asOperator((actor) => keys(actor.id)),
		issueKey: (name: string, canPrint: boolean, expiresDays?: number) =>
			asUser((user) => issueKey(user.id, user.authVersion, name, canPrint, expiresDays)),
		revokeKey: (id: string) => asOperator((actor) => revokeKey(actor.id, id))
	};
});
export class ManageJobs extends Context.Service<ManageJobs, Effect.Success<typeof manageJobs>>()(
	'perilune/ManageJobs'
) {}

export const uploads = Effect.gen(function* () {
	const { beginUpload, readBody, upload, state } = yield* JobService;
	return {
		beginUpload,
		readBody,
		upload: (name: string, bytes: Uint8Array) =>
			Effect.flatMap(UploadAuthorization, (authorized) => upload(name, bytes, authorized)),
		available: SubscriptionRef.get(state).pipe(Effect.map((s) => s.available))
	};
});
export class Uploads extends Context.Service<Uploads, Effect.Success<typeof uploads>>()(
	'perilune/Uploads'
) {}
