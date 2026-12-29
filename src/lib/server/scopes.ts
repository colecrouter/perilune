import { sqlTransactionReservation } from './auth/sql-reservation.js';
import { MeshPersistenceLive } from './mesh-persistence.js';
import { accountMailLayer } from './account-mail-service.js';
import { mailConfig } from './auth/mail-config.js';
import { FilamentChangeStore, FilamentChangeStoreLive } from './filament-change-settings.js';
import { PreferenceServiceLive } from './preference-service.js';
import {
	SafetyService,
	SafetyServiceLive,
	SafetySettings,
	SafetyDisabled
} from './safety-service.js';
import {
	LiveActionService,
	LiveActionServiceLive,
	LiveActionSettings,
	LiveActionDisabled
} from './live-action-service.js';
import { SlicerServiceLive } from './slicer-service.js';
import { ConsoleServiceLive } from './console-service.js';
import { NotificationServiceLive, NotificationSettings } from './notification-service.js';
import {
	ConfigurationApplicationService,
	ConfigurationApplicationServiceLive,
	ConfigurationApplicationSettings
} from './config-application-service.js';
import {
	ConfigurationService,
	ConfigurationServiceLive,
	ConfigurationSettings
} from './config-service.js';
import { authority, slicerKeyCheck } from './authority.js';
import { authService } from './auth/index.js';
import { Effect, Layer, ManagedRuntime, SubscriptionRef } from 'effect';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { registerDevelopmentLifecycle } from 'sveltekit-effect/dev';
import { registerNodeLifecycle } from 'sveltekit-effect/node';
import { RequestRuntime } from 'sveltekit-effect/server';
import { ActionStoreLive } from './action-store.js';
import { PrinterService, PrinterServiceLive, makePrinterService } from './printer-service.js';
import { MoonrakerConfig, MoonrakerServiceLive } from './moonraker.js';
import { MoonrakerBridgeLive } from './moonraker-bridge.js';
import { CameraConfig, CameraServiceLive } from './camera.js';
import {
	CameraSetupService,
	CameraSetupServiceLive,
	CameraSetupSettings
} from './camera-setup-service.js';
import { JobServiceLive, JobsConfig } from './job-service.js';
import { LiveMeshServiceLive, LiveMeshDisabled } from './live-mesh-service.js';

import { liveQueries } from './live-queries.js';
import { slicerAccess } from './slicer-http.js';
import {
	Observation,
	observation,
	Controls,
	controls,
	Catalog,
	catalog,
	ManageJobs,
	manageJobs,
	Uploads,
	uploads,
	FilamentDiscovery,
	filamentDiscovery,
	CameraDiscovery,
	cameraDiscovery,
	ConsoleCommands,
	consoleCommands,
	PersonalSettings,
	personalSettings
} from './capabilities.js';

// The full graph is private to this composition root. A route can only
// execute programs through the named, projected executors below.
const filename = process.env.PERILUNE_DATABASE ?? './data/perilune.sqlite';
const cameraBaseUrl = process.env.PERILUNE_CAMERA_COMPANION_URL?.trim() ?? '';
const cameraLayer = CameraServiceLive.pipe(
	Layer.provide(
		Layer.succeed(CameraConfig, {
			baseUrl: cameraBaseUrl
		})
	)
);
const moonrakerUrl = process.env.PERILUNE_MOONRAKER_URL?.trim();
if (moonrakerUrl) {
	let url: URL;
	try {
		url = new URL(moonrakerUrl);
	} catch {
		throw new Error('PERILUNE_MOONRAKER_URL must be a valid ws/wss endpoint.');
	}
	if (
		!['ws:', 'wss:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		throw new Error(
			'PERILUNE_MOONRAKER_URL must be a ws/wss endpoint without credentials, query, or fragment. Use PERILUNE_MOONRAKER_API_KEY for authentication.'
		);
}
const databaseLayer = SqliteClient.layer({ filename });
const actionStoreLayer = ActionStoreLive.pipe(Layer.provide(databaseLayer));
const printerLayer = (moonrakerUrl ? makePrinterService('moonraker') : PrinterServiceLive).pipe(
	Layer.provideMerge(actionStoreLayer)
);
const moonrakerConfigLayer = Layer.succeed(MoonrakerConfig, {
	url: moonrakerUrl ?? '',
	discoverWebcams: Boolean(cameraBaseUrl),
	liveMeshEnabled: process.env.PERILUNE_LIVE_MESH === 'true',
	liveControlsEnabled: process.env.PERILUNE_LIVE_CONTROLS === 'true',
	pidCalibrationEnabled:
		process.env.PERILUNE_LIVE_PID === 'true' && process.env.PERILUNE_LIVE_CONTROLS === 'true',
	...(process.env.PERILUNE_MOONRAKER_API_KEY
		? { apiKey: process.env.PERILUNE_MOONRAKER_API_KEY }
		: {})
});
const liveServices = Layer.mergeAll(
	printerLayer,
	cameraLayer,
	MoonrakerServiceLive.pipe(Layer.provide(moonrakerConfigLayer))
);
const coreLayer = moonrakerUrl
	? MoonrakerBridgeLive.pipe(Layer.provideMerge(liveServices))
	: Layer.merge(printerLayer, cameraLayer);
const safetyLayer = moonrakerUrl
	? SafetyServiceLive.pipe(
			Layer.provide(moonrakerConfigLayer),
			Layer.provide(
				Layer.succeed(SafetySettings, {
					enabled: [
						'PERILUNE_LIVE_CONTROLS',
						'PERILUNE_LIVE_MESH',
						'PERILUNE_LIVE_CONFIGURATION'
					].some((name) => process.env[name] === 'true')
				})
			),
			Layer.provide(databaseLayer),
			Layer.provide(liveServices),
			Layer.provideMerge(coreLayer)
		)
	: Layer.merge(coreLayer, SafetyDisabled);
const configurationLayer = ConfigurationServiceLive.pipe(
	Layer.provide(
		Layer.succeed(ConfigurationSettings, {
			moonrakerUrl: moonrakerUrl ?? '',
			apiKey: process.env.PERILUNE_MOONRAKER_API_KEY,
			klipperWorkingDirectory: process.env.PERILUNE_KLIPPER_WORKING_DIRECTORY
		})
	),
	Layer.provide(databaseLayer)
);
const meshPersistenceLayer = MeshPersistenceLive.pipe(
	Layer.provide(configurationLayer),
	Layer.provide(
		Layer.succeed(ConfigurationSettings, {
			moonrakerUrl: moonrakerUrl ?? '',
			apiKey: process.env.PERILUNE_MOONRAKER_API_KEY
		})
	),
	Layer.provide(databaseLayer),
	Layer.provide(liveServices)
);
const commandsLayer = moonrakerUrl
	? LiveMeshServiceLive.pipe(
			Layer.provide(meshPersistenceLayer),
			Layer.provide(actionStoreLayer),
			Layer.provide(databaseLayer),
			Layer.provideMerge(safetyLayer),
			Layer.provide(liveServices)
		)
	: Layer.merge(safetyLayer, LiveMeshDisabled);
const jobsLayer = JobServiceLive.pipe(
	Layer.provide(
		Layer.succeed(JobsConfig, {
			moonrakerUrl: moonrakerUrl ?? '',
			liveFiles: process.env.PERILUNE_LIVE_CONTROLS === 'true',
			apiKey: process.env.PERILUNE_MOONRAKER_API_KEY,
			checkSlicerKey: slicerKeyCheck(authService),
			checkUser: (id, epoch) => {
				const user = authService?.db
					.prepare('SELECT role, authVersion FROM user WHERE id=?')
					.get(id) as { role: string; authVersion: number } | undefined;
				return Boolean(
					user && ['owner', 'operator'].includes(user.role) && user.authVersion === epoch
				);
			}
		})
	),
	Layer.provide(databaseLayer),
	Layer.provideMerge(commandsLayer)
);
const liveActionsLayer = moonrakerUrl
	? LiveActionServiceLive.pipe(
			Layer.provide(
				Layer.succeed(LiveActionSettings, {
					enabled: process.env.PERILUNE_LIVE_CONTROLS === 'true',
					filamentEnabled: process.env.PERILUNE_LIVE_FILAMENT === 'true',
					zEnabled: process.env.PERILUNE_LIVE_Z_CALIBRATION === 'true',
					consoleEnabled: process.env.PERILUNE_LIVE_CONSOLE === 'true',
					pidEnabled: process.env.PERILUNE_LIVE_PID === 'true',
					target: moonrakerUrl
				})
			),
			Layer.provide(databaseLayer),
			Layer.provide(actionStoreLayer),
			Layer.provide(liveServices),
			Layer.provideMerge(jobsLayer)
		)
	: Layer.merge(jobsLayer, LiveActionDisabled);
const applicationLayer = ConfigurationApplicationServiceLive.pipe(
	Layer.provide(
		Layer.succeed(ConfigurationApplicationSettings, {
			enabled: process.env.PERILUNE_LIVE_CONFIGURATION === 'true',
			discardEnabled: process.env.PERILUNE_LIVE_CONTROLS === 'true'
		})
	),
	Layer.provide(
		Layer.succeed(ConfigurationSettings, {
			moonrakerUrl: moonrakerUrl ?? '',
			apiKey: process.env.PERILUNE_MOONRAKER_API_KEY,
			klipperWorkingDirectory: process.env.PERILUNE_KLIPPER_WORKING_DIRECTORY
		})
	),
	Layer.provide(configurationLayer),
	Layer.provide(databaseLayer),
	Layer.provideMerge(liveActionsLayer)
);
const notificationLayer = NotificationServiceLive.pipe(
	Layer.provide(databaseLayer),
	Layer.provide(
		Layer.succeed(NotificationSettings, {
			origin: process.env.PERILUNE_ORIGIN ?? 'http://localhost:4181',
			valid: ({ id, epoch }) => {
				const user = authService?.db.prepare('SELECT authVersion FROM user WHERE id=?').get(id);
				return Boolean(user && Number(user.authVersion) === epoch);
			}
		})
	),
	Layer.provideMerge(applicationLayer)
);
const consoleLayer = ConsoleServiceLive.pipe(
	Layer.provide(databaseLayer),
	Layer.provideMerge(notificationLayer)
);
const slicerLayer = SlicerServiceLive.pipe(
	Layer.provide(databaseLayer),
	Layer.provideMerge(consoleLayer)
);
const cameraSetupLayer = CameraSetupServiceLive.pipe(
	Layer.provide(
		Layer.succeed(CameraSetupSettings, {
			baseUrl: process.env.PERILUNE_CAMERA_COMPANION_URL?.trim() ?? '',
			webOrigin: process.env.PERILUNE_PRINTER_WEB_ORIGIN?.trim() || undefined
		})
	),
	Layer.provide(databaseLayer),
	Layer.provideMerge(slicerLayer)
);
const application = ManagedRuntime.make(
	Layer.mergeAll(
		databaseLayer,
		cameraSetupLayer,
		accountMailLayer(authService, mailConfig()),
		FilamentChangeStoreLive.pipe(Layer.provide(databaseLayer)),
		...(moonrakerUrl ? [liveServices] : []),
		configurationLayer,
		PreferenceServiceLive.pipe(Layer.provide(databaseLayer))
	)
);
// Hold the same connection reservation used by all process SQL services. This
// queues their writes asynchronously while Better Auth owns SQLite's writer.
authService?.setTransactionReservation(
	sqlTransactionReservation(() => application.runPromise(SqliteClient.SqliteClient))
);
const shutdownSignal = new AbortController();
const integration = RequestRuntime.make();
const lifecycle = {
	dispose: async () => {
		shutdownSignal.abort();
		await integration.dispose();
		await application.dispose();
		authService?.close();
	}
};
registerDevelopmentLifecycle(import.meta.hot, lifecycle);
const unregister = registerNodeLifecycle(lifecycle);
import.meta.hot?.dispose(unregister);

// Expose the Kit hook and startup action without exposing either runner.
export const handleRequest = integration.handle;
export const startApplication = async () => {
	await application.context();
};
export const { printerUpdates, dashboardUpdates, consoleUpdates } = liveQueries(
	application,
	shutdownSignal.signal,
	authService
);

// Share the process graph with background workers and live queries. Only projections
// are retained by Kit. No request can build, own or dispose a printer connection.
const services = Layer.effectContext(application.contextEffect);
const access = authority(authService);
const reads = integration.retain(
	Layer.mergeAll(
		Layer.effect(Observation, observation),
		Layer.effect(Catalog, catalog),
		Layer.effect(PersonalSettings, personalSettings)
	).pipe(Layer.provide(services))
);
const transfer = integration.retain(Layer.effect(Uploads, uploads).pipe(Layer.provide(services)));
const operations = integration.retain(
	Layer.mergeAll(
		Layer.effect(Controls, controls),
		Layer.effect(ManageJobs, manageJobs),
		Layer.effect(FilamentDiscovery, filamentDiscovery),
		Layer.effect(ConsoleCommands, consoleCommands)
	).pipe(Layer.provide(services))
);
const administration = integration.retain(
	Layer.mergeAll(
		Layer.effect(ConfigurationService, ConfigurationService),
		Layer.effect(ConfigurationApplicationService, ConfigurationApplicationService),
		Layer.effect(CameraSetupService, CameraSetupService),
		Layer.effect(CameraDiscovery, cameraDiscovery),
		Layer.effect(SafetyService, SafetyService),
		Layer.effect(LiveActionService, LiveActionService),
		Layer.effect(FilamentChangeStore, FilamentChangeStore)
	).pipe(Layer.provide(services))
);

export const Public = integration.withRequestContext(access.public);
export const Authenticated = integration
	.withDefaults(reads)
	.withRequestContext(access.authenticated);
const operating = integration.withDefaults(Layer.mergeAll(reads, operations, transfer));
export const Operator = operating.withRequestContext(access.operator);
export const Owner = operating.withDefaults(administration).withRequestContext(access.owner);

// Slicer credentials grant neither an interactive session nor key administration.
// The transport validates the key before every upload and start.
export const Slicer = integration
	.withDefaults(transfer)
	.withDefaults(Layer.effectContext(slicerAccess).pipe(Layer.provide(services)));

// Liveness only. A public health check cannot inspect the printer snapshot.
export const health = integration.handler(() =>
	Effect.flatMap(PrinterService, (p) =>
		SubscriptionRef.get(p.state).pipe(Effect.map((state) => (state ? 'ok' : 'starting')))
	).pipe(Effect.provide(services), Effect.orDie)
);
