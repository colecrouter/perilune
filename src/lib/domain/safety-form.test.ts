import { expect, test } from 'vite-plus/test';
import { parseSafetyForm, parseSafetyReview } from './safety.js';

const id = crypto.randomUUID();
const recoveryOf = crypto.randomUUID();

test('a safety form retains its submission, recovery and run identities', () => {
	expect(parseSafetyForm({ id, intent: 'emergency', confirmed: 'true' })).toEqual({
		id,
		confirmed: true,
		operation: { type: 'emergency' }
	});
	const runId = crypto.randomUUID();
	expect(
		parseSafetyForm({
			id,
			intent: 'stop',
			confirmed: 'true',
			recoveryOf,
			filename: 'part.gcode',
			runId
		}).operation
	).toEqual({ type: 'stop', recoveryOf, expectedJob: { filename: 'part.gcode', runId } });
	for (const data of [
		{ id, intent: 'restart', recoveryOf },
		{ id, intent: 'restart', recoveryOf, confirmed: 'false' },
		{ id, intent: 'restart', recoveryOf: '', confirmed: 'true' },
		{ id: 'component-key', intent: 'emergency', confirmed: 'true' },
		{ id, intent: 'acknowledge', confirmed: 'true' },
		{ id, intent: 'stop', recoveryOf, filename: ['a', 'b'], runId, confirmed: 'true' }
	])
		expect(() => parseSafetyForm(data)).toThrow();
});

test('reviews require confirmation and no longer accept a standalone acknowledgement', () => {
	for (const intent of ['review', 'verify'])
		expect(parseSafetyReview({ actionId: id, intent, confirmed: 'true' })).toEqual({
			id,
			intent,
			confirmed: 'true'
		});
	for (const data of [
		{ actionId: id, intent: 'acknowledge', confirmed: 'true' },
		{ actionId: id, intent: 'verify' },
		{ actionId: 'other', intent: 'verify', confirmed: 'true' }
	])
		expect(() => parseSafetyReview(data)).toThrow();
});
