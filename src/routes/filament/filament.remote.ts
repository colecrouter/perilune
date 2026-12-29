import { createHash } from 'node:crypto';
import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { Effect, Schema } from 'effect';
import { Session } from '#lib/server/authority.js';
import { Operator, Owner } from '#lib/server/scopes.js';
import { Observation, Controls, FilamentDiscovery } from '#lib/server/capabilities.js';
import { FilamentChangeStore } from '#lib/server/filament-change-settings.js';
import { FilamentChangeSettings, filamentSetupReason } from '#lib/domain/filament-change.js';

const target = createHash('sha256')
	.update(process.env.PERILUNE_MOONRAKER_URL?.trim() || 'simulator')
	.digest('hex');
const discovery = Effect.gen(function* () {
	const mode = yield* (yield* Observation).mode;
	const { ready, capability } = yield* yield* FilamentDiscovery;
	return { capability, ready, mode };
});
export const getFilamentSetup = query(
	Operator.handler(function* () {
		const settings = yield* (yield* Controls).filament(target).pipe(Effect.orDie);
		const discovered = yield* discovery;
		(yield* Session).check();
		return {
			settings,
			...discovered,
			reason: filamentSetupReason(settings, discovered.capability)
		};
	})
);
export const saveFilamentSetup = command(
	Schema.toStandardSchemaV1(FilamentChangeSettings),
	Owner.handler(function* (value: typeof FilamentChangeSettings.Type) {
		const { capability } = yield* discovery;
		if (!['disabled', 'slicer'].includes(value.mode))
			error(409, 'Choose the slicer-managed workflow. Older plans are retained only for recovery.');
		if (value.mode !== 'disabled') {
			const reason = filamentSetupReason(value, capability);
			if (reason) error(409, reason);
		}
		const store = yield* FilamentChangeStore;
		(yield* Session).check();
		if (!(yield* store.put(target, value).pipe(Effect.orDie)))
			error(
				409,
				'Setup changed or a printer action/guidance session is active. Finish it and reload before saving.'
			);
		yield* Effect.promise(async () => {
			await getFilamentSetup().refresh();
		});
	})
);
