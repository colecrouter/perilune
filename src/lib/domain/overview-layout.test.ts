import { expect, it } from 'vite-plus/test';
import {
	checkedOverviewLayout,
	overviewLayout,
	overviewPreset,
	pairedPanels
} from './overview-layout.js';
import { preferencePatch } from './preferences.js';
it('defaults old or invalid layouts and refuses duplicate, missing or unknown panels', () => {
	for (const value of [
		undefined,
		null,
		{},
		{ ...overviewPreset('balanced'), order: ['camera', 'camera', 'history', 'connection'] },
		{ ...overviewPreset('balanced'), hidden: ['camera', 'camera'] },
		{ ...overviewPreset('balanced'), order: ['camera'] },
		{ ...overviewPreset('balanced'), hidden: ['job'] }
	]) {
		expect(overviewLayout(value)).toEqual(overviewPreset('balanced'));
		if (value !== undefined) expect(() => preferencePatch({ overviewLayout: value })).toThrow();
	}
});
it('accepts all panels hidden while mandatory state remains outside layout preferences', () => {
	const value = {
		...overviewPreset('camera'),
		order: ['connection', 'history', 'temperature', 'camera'],
		hidden: ['connection', 'history', 'temperature', 'camera']
	};
	expect(checkedOverviewLayout(value)).toEqual(value);
	expect(() => preferencePatch({ overviewLayout: { ...value, safety: false } })).toThrow();
});

it('pairs adjacent visible panels without leaving orphan columns around compact or wide modules', () => {
	const layout = overviewPreset('balanced');
	expect([...pairedPanels(layout, true, false)]).toEqual(['camera', 'temperature']);
	expect([...pairedPanels(layout, false, false)]).toEqual(['temperature', 'history']);
	expect([...pairedPanels(overviewPreset('camera'), true, false)]).toEqual([
		'temperature',
		'history'
	]);
	expect(pairedPanels(overviewPreset('compact'), true, false).size).toBe(0);
	const hidden = { ...layout, hidden: ['temperature'] as const };
	expect(pairedPanels(hidden, false, false).size).toBe(0);
	expect([...pairedPanels(hidden, false, true)]).toEqual(['temperature', 'history']);
	const custom = { ...layout, order: ['history', 'connection', 'temperature', 'camera'] as const };
	expect(pairedPanels(custom, false, false).size).toBe(0);
	expect([...pairedPanels(custom, true, false)]).toEqual(['temperature', 'camera']);
});
