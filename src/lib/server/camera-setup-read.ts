import { Effect } from 'effect';
import { CameraSetupService } from './camera-setup-service.js';
import { cameraCandidateSummary } from './camera-input.js';
import { CameraDiscovery, Observation } from './capabilities.js';
import { Session } from './authority.js';

export const cameraCandidates = Effect.flatten(CameraDiscovery);

/** Finite local reads only. Opening settings never probes a source or companion. */
export const cameraSetupSnapshot = () =>
	Effect.gen(function* () {
		const status = yield* (yield* CameraSetupService).status;
		const current = yield* (yield* Observation).camera;
		const candidates = yield* cameraCandidates;
		(yield* Session).check();
		return { status, current, candidates: candidates.map(cameraCandidateSummary) };
	});
