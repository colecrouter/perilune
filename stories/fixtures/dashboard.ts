import type { CameraDescriptor } from '#lib/domain/camera.js';
import { initialSnapshot } from '#lib/domain/printer.js';
import type { TemperatureSample } from '#lib/domain/temperature.js';
import colorBars from '../../scripts/fixtures/camera/snapshot.jpg?url';

export type DashboardScenario =
	| 'idle'
	| 'printing'
	| 'camera'
	| 'paused'
	| 'blocked'
	| 'reconnecting'
	| 'startupFailure';

const at = Date.parse('2026-04-03T14:10:08Z');

export function dashboardScenario(state: DashboardScenario) {
	const printer = { ...initialSnapshot(), failureNotices: [] };
	printer.mode = 'moonraker';
	printer.liveControls = true;
	printer.safety = { enabled: true, halted: false, actions: [] };
	printer.updatedAt = printer.telemetryAt = at;
	printer.job.runId = '33bb9db7-d2f1-4e89-a4c9-3770f5904b27';

	if (state === 'idle' || state === 'startupFailure') {
		printer.job = {
			state: state === 'idle' ? 'standby' : 'unknown',
			filename: '',
			progress: null,
			layer: null,
			totalLayers: null,
			remainingMinutes: null
		};
		printer.heaters = { nozzle: { current: 25, target: 0 }, bed: { current: 24, target: 0 } };
	}
	if (state === 'paused') printer.job.state = 'paused';
	if (state === 'blocked') {
		printer.liveRecovery = {
			id: 'e3ecba68-8111-4dbf-aa0c-ecc82c111ae0',
			message: 'The stop request could not be confirmed. Check the printer before continuing.'
		};
		printer.actions.push({
			...printer.liveRecovery,
			status: 'unknown',
			label: 'Stop print',
			createdAt: at
		});
	}
	if (state === 'reconnecting') {
		printer.connection = 'reconnecting';
		printer.klippy = 'unknown';
		printer.telemetryReady = false;
	}
	if (state === 'startupFailure') {
		printer.klippy = 'error';
		printer.telemetryReady = false;
	}

	const camera: CameraDescriptor = {
		name: 'Synthetic color bars',
		configured: state === 'camera',
		snapshotOnly: state === 'camera',
		generation: 0,
		streamUrl: null,
		mseUrl: null,
		snapshotUrl: state === 'camera' ? colorBars : null,
		rotation: 0,
		flipHorizontal: false,
		flipVertical: false
	};

	const history: TemperatureSample[] = Array.from({ length: 181 }, (_, i) => ({
		at: at - (180 - i) * 5000,
		readings: {
			extruder: {
				...printer.heaters.nozzle,
				current: printer.heaters.nozzle.current! + Math.sin(i)
			},
			heater_bed: {
				...printer.heaters.bed,
				current: printer.heaters.bed.current! + 0.3 * Math.cos(i)
			}
		}
	}));
	return { initial: { printer, camera }, history };
}
