import { expect, test } from 'vite-plus/test';
import { parseActionForm } from './action-form.js';
const data = (values: Record<string, unknown>) => ({ id: crypto.randomUUID(), ...values });
test('decodes explicit heater and job forms without inferring current job identity', () => {
	expect(
		parseActionForm(data({ intent: 'temperature', heater: 'bed', target: '60' })).command
	).toEqual({ type: 'temperature', heater: 'bed', target: 60 });
	expect(
		parseActionForm(data({ intent: 'pause', filename: 'example.gcode', runId: 'run' })).command
	).toEqual({ type: 'pause', expectedJob: { filename: 'example.gcode', runId: 'run' } });
});
test('rejects blank targets, nested, repeated and missing fields, unsupported intents and unconfirmed cancellation', () => {
	for (const values of [
		{ intent: 'temperature', heater: 'bed', target: '' },
		{ intent: 'temperature', heater: 'bed', target: 'NaN' },
		{ intent: 'move' },
		{
			intent: 'cancel',
			filename: 'file',
			runId: '',
			coolBed: 'true',
			coolNozzle: 'true',
			confirmed: 'false'
		},
		{
			intent: 'cancel',
			filename: 'file',
			runId: '',
			coolBed: 'oops',
			coolNozzle: 'true',
			confirmed: 'true'
		}
	])
		expect(() => parseActionForm(data(values))).toThrow();
	for (const axes of [['all', 'z'], { value: 'all' }, new File([], 'all'), undefined])
		expect(() => parseActionForm(data({ intent: 'home', axes }))).toThrow();
	expect(() => parseActionForm(Object.create({ ...data({ intent: 'cooldown' }) }))).toThrow();
});
