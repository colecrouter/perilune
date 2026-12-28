import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { remoteRecord } from '#lib/server/remote-input.js';
import { write } from '#lib/server/camera-setup-operations.js';
import { CameraSetupService } from '#lib/server/camera-setup-service.js';
import { cameraCandidateSummary } from '#lib/server/camera-input.js';
import { installationOrigin } from '#lib/server/auth/index.js';
import { cameraSetupSnapshot } from '#lib/server/camera-setup-read.js';
import { Authenticated, Owner } from '#lib/server/scopes.js';
import { Session, sessionSignal } from '#lib/server/authority.js';
import { Observation } from '#lib/server/capabilities.js';

export const getCameraSetup = query(Owner.handler(cameraSetupSnapshot));
export const getLocalCameras = query(
	Owner.handler(() =>
		Effect.gen(function* () {
			const service = yield* CameraSetupService;
			const devices = yield* service.devices(yield* sessionSignal).pipe(Effect.orDie);
			(yield* Session).check();
			return devices.map(cameraCandidateSummary);
		}).pipe(Effect.scoped)
	)
);

export const updateCameraSetup = command(remoteRecord(8192), Owner.handler(write));
export const captureCamera = command(
	Authenticated.handler(() =>
		Effect.gen(function* () {
			const request = new Request(installationOrigin + '/api/camera/snapshot', {
				signal: yield* sessionSignal
			});
			const response = yield* (yield* Observation).proxy('snapshot', request);
			if (!response.ok || !response.headers.get('content-type')?.startsWith('image/jpeg')) {
				if (response.body) yield* Effect.promise(() => response.body!.cancel());
				error(503, 'Snapshot unavailable. Live video may still work. Try again shortly.');
			}
			const bytes = yield* Effect.promise(() => response.arrayBuffer());
			(yield* Session).check();
			return new Uint8Array(bytes);
		}).pipe(Effect.scoped)
	)
);
