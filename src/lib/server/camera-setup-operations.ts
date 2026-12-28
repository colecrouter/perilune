import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { OwnerAccess, Session, sessionSignal } from './authority.js';
import { CameraSetupService, CameraSetupError } from './camera-setup-service.js';
import { cameraCandidates } from './camera-setup-read.js';

export const write = (body: Record<string, unknown>) =>
	Effect.gen(function* () {
		const session = yield* Session;
		const { actor } = yield* OwnerAccess;
		const service = yield* CameraSetupService;
		const id = session.identity.session.id;
		const signal = yield* sessionSignal;
		let operation: Effect.Effect<unknown, Error>;
		if (body.operation === 'test') {
			let input = body.input;
			if (typeof body.localCandidate === 'string') {
				const devices = yield* service.devices(signal);
				const selected = devices.find((item) => item.id === body.localCandidate);
				if (!selected) error(409, 'This local camera is no longer available. Scan again.');
				input = selected.input;
			} else if ((input as { kind?: unknown })?.kind === 'local')
				error(400, 'Choose a detected local camera.');
			else if (typeof body.candidate === 'string') {
				const candidate = (yield* cameraCandidates).find((item) => item.id === body.candidate);
				if (!candidate) error(409, 'The discovered camera changed. Refresh and choose it again.');
				input = candidate.input;
			}
			operation = service.test(id, input, signal);
		} else if (body.operation === 'save' && typeof body.token === 'string') {
			operation = service.save(id, body.token, actor.authorized);
		} else if (body.operation === 'reset' && Number.isSafeInteger(body.revision)) {
			operation = service.reset(Number(body.revision), actor.authorized);
		} else error(400, 'Choose a camera setup action.');
		const result = yield* operation;
		session.check();
		return result;
	}).pipe(
		Effect.scoped,
		Effect.match({
			onSuccess: (value) => value,
			onFailure: (cause) =>
				error(
					400,
					cause instanceof CameraSetupError
						? cause.message
						: 'Camera settings could not be saved. Try again.'
				)
		})
	);
