import { error } from '@sveltejs/kit';
import { Effect } from 'effect';
import { OwnerAccess } from './authority.js';
import { ConfigurationApplicationService } from './config-application-service.js';
import { conflict } from './operation-result.js';
import type { ExternalFileReview } from '#lib/domain/config-application.js';

export const acceptExternal = (review: ExternalFileReview) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		return yield* (yield* ConfigurationApplicationService).acceptExternal(review, actor);
	}).pipe(conflict);

export const status = () =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		return yield* (yield* ConfigurationApplicationService).status(actor);
	}).pipe(conflict);

export const review = () =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		return yield* (yield* ConfigurationApplicationService).reviewPending(actor);
	}).pipe(conflict);

export const snapshot = ({ snapshot, side }: Record<string, string>) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		if (!snapshot || (side !== 'before' && side !== 'after'))
			error(400, 'Choose a configuration snapshot.');
		return yield* (yield* ConfigurationApplicationService).snapshot(snapshot, side, actor);
	}).pipe(conflict);

function reviewedSources(input: unknown) {
	if (
		!input ||
		typeof input !== 'object' ||
		!('root' in input) ||
		typeof input.root !== 'string' ||
		!('fingerprint' in input) ||
		typeof input.fingerprint !== 'string'
	)
		error(400, 'Supply a valid source review.');
	return { root: input.root, fingerprint: input.fingerprint };
}

export const write = (body: Record<string, unknown>) =>
	Effect.gen(function* () {
		const { actor } = yield* OwnerAccess;
		const service = yield* ConfigurationApplicationService;
		const { id, action, revertOf, pending, path, expectedVersion, text } = body;
		if (typeof id !== 'string') error(400, 'Supply an operation ID.');
		if (action === 'check') return yield* service.check(id, actor);
		if (body.confirmedRestart !== true) error(400, 'Explicitly confirm the printer restart.');
		if (action === 'revert' && typeof revertOf === 'string')
			return yield* service.submit({ id, revertOf, confirmedRestart: true }, actor);
		if (action === 'savePending' || action === 'discardPending') {
			if (typeof pending !== 'string' || !body.sources)
				error(400, 'Review all pending calibration settings first.');
			return yield* service.submit(
				{
					...(action === 'discardPending' ? { discard: true as const } : {}),
					id,
					pending,
					sources: reviewedSources(body.sources),
					confirmedRestart: true
				},
				actor
			);
		}
		if (
			action !== 'apply' ||
			typeof path !== 'string' ||
			typeof expectedVersion !== 'string' ||
			typeof text !== 'string'
		)
			error(400, 'Supply reviewed configuration source and its revision.');
		return yield* service.submit(
			{
				id,
				path,
				expectedVersion,
				text,
				sources: body.sources === undefined ? undefined : reviewedSources(body.sources),
				confirmedRestart: true
			},
			actor
		);
	}).pipe(conflict);
