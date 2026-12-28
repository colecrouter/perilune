import { reconcilePrinterSubmission } from './printer-action-reconciliation.js';
import { createHash } from 'node:crypto';
import { jobOwner } from './job-attribution.js';
import { SlicerService, SlicerServiceLive } from './slicer-service.js';
import { LiveMeshService, LiveMeshServiceLive } from './live-mesh-service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vite-plus/test';
import { Effect, Layer, ManagedRuntime, SubscriptionRef } from 'effect';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import { SqlClient } from 'effect/sql/SqlClient';
import { ActionStoreLive } from './action-store.js';
import { PrinterService, makePrinterService } from './printer-service.js';
import { MoonrakerBridgeLive } from './moonraker-bridge.js';
import {
	MoonrakerService,
	MoonrakerCommandError,
	emptyMoonrakerSnapshot,
	type MoonrakerSnapshot,
	type ControlOperation
} from './moonraker.js';
import { JobService, JobServiceLive, JobsConfig } from './job-service.js';
import {
	LiveActionService,
	LiveActionServiceLive,
	LiveActionSettings,
	movementScript
} from './live-action-service.js';
import { printerAdmission, printerInterlock } from './printer-admission.js';
import type { ActionRequest } from '#lib/domain/printer.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
});
const owner = { id: 'owner', name: 'Owner', role: 'owner', authorized: () => true };
async function fixture(
	filename = ':memory:',
	filamentEnabled = true,
	consoleEnabled = false,
	pidEnabled = false
) {
	let printKeyValid = true;
	const state = await Effect.runPromise(
		SubscriptionRef.make<MoonrakerSnapshot>({
			...emptyMoonrakerSnapshot(),
			connection: 'connected' as const,
			klippy: 'ready' as const,
			telemetryReady: true,
			generation: 1,
			availableObjects: [
				'toolhead',
				'idle_timeout',
				'print_stats',
				'heater_bed',
				'extruder',
				'virtual_sdcard'
			],
			pidTelemetry: {
				available: true,
				limits: { nozzle: { min: 0, max: 280 }, bed: { min: 0, max: 130 } },
				pending: {}
			},
			filament: {
				canExtrude: true,
				position: 100,
				active: 'extruder',
				maxDistance: 50,
				minTemp: 170
			},
			updatedAt: Date.now(),
			liveMesh: {
				enabled: true,
				pendingConfig: false,
				plan: { min: [20, 20], max: [100, 100], offset: [0, 0], rows: 3, columns: 3, samples: 1 }
			},
			job: { ...emptyMoonrakerSnapshot().job, state: 'complete' as const },
			heaters: { bed: { current: 25, target: 0 }, nozzle: { current: 25, target: 0 } },
			heaterLimits: { bed: { min: 0, max: 130 }, nozzle: { min: 0, max: 280 } },
			motion: {
				position: { x: 100, y: 100, z: 20 },
				limits: { x: { min: -5, max: 220 }, y: { min: -5, max: 220 }, z: { min: 0, max: 250 } },
				homed: ['x', 'y', 'z'] as Array<'x' | 'y' | 'z'>,
				busy: false,
				calibration: false
			}
		})
	);
	const operations: ControlOperation[] = [];
	let behavior:
		| 'normal'
		| 'drop'
		| 'unobserved'
		| 'stagedResume'
		| 'resumeNewRun'
		| 'dropAfterCancel'
		| 'newJobAfterCancel'
		| 'cancelStillPrinting'
		| 'defect' = 'normal';
	let afterControl: (() => Promise<void>) | undefined;
	let beforeRefresh: (() => Promise<void>) | undefined;
	const transport = Layer.succeed(MoonrakerService, {
		state,
		refresh: (generation) =>
			Effect.gen(function* () {
				if (beforeRefresh) yield* Effect.promise(beforeRefresh);
				const s = yield* SubscriptionRef.get(state);
				if (generation !== s.generation)
					return yield* Effect.fail(new MoonrakerCommandError({ sent: false }));
				return s;
			}),
		command: () => Effect.void,
		control: (op, generation, permit) =>
			Effect.gen(function* () {
				const s = yield* SubscriptionRef.get(state);
				if (generation !== s.generation)
					return yield* Effect.fail(new MoonrakerCommandError({ sent: false }));
				if (permit && !permit())
					return yield* Effect.fail(new MoonrakerCommandError({ sent: false }));
				operations.push(op);
				if (behavior === 'defect') return yield* Effect.die('fixture defect');
				if (behavior === 'drop' || (behavior === 'dropAfterCancel' && op.type === 'controlScript'))
					return yield* Effect.fail(new MoonrakerCommandError({ sent: true }));
				if (
					behavior === 'unobserved' ||
					(behavior === 'stagedResume' && op.type === 'job' && op.method === 'resume')
				)
					return;
				if (op.type === 'controlScript' && ['M600\nM400', 'RESUME\nM400'].includes(op.script)) {
					if (behavior === 'stagedResume' && op.script.startsWith('RESUME')) return;
					yield* SubscriptionRef.update(state, (s) => ({
						...s,
						paused: op.script.startsWith('M600'),
						job: {
							...s.job,
							state: op.script.startsWith('M600') ? ('paused' as const) : ('printing' as const)
						},
						motion: { ...s.motion, busy: !op.script.startsWith('M600') }
					}));
					return;
				}
				if (op.type === 'pidCalibrate')
					yield* SubscriptionRef.update(state, (s) => ({
						...s,
						liveMesh: { ...s.liveMesh!, pendingConfig: true },
						pidTelemetry: {
							...s.pidTelemetry!,
							pending: { [op.heater]: { kp: 20, ki: 1.2, kd: 80 } }
						}
					}));
				if (op.type === 'controlScript')
					yield* SubscriptionRef.update(state, (s): MoonrakerSnapshot => {
						const heaters = structuredClone(s.heaters);
						for (const match of op.script.matchAll(/HEATER=(heater_bed|extruder) TARGET=(\d+)/g))
							heaters[match[1] === 'heater_bed' ? 'bed' : 'nozzle'].target = Number(match[2]);
						if (
							op.script.startsWith('SAVE_GCODE_STATE NAME=perilune_swap_') &&
							op.script.includes('G91')
						) {
							const lift = Number(op.script.match(/G1 Z([\d.]+)/)![1]);
							const xy = op.script.match(/G1 X(-?[\d.]+) Y(-?[\d.]+)/)!;
							const position = {
								x: s.motion.position.x! + Number(xy[1]),
								y: s.motion.position.y! + Number(xy[2]),
								z: s.motion.position.z! + lift
							};
							return {
								...s,
								motion: { ...s.motion, position },
								gcodePosition: { ...position, e: s.gcodePosition!.e }
							};
						}
						const feed = op.script.match(/G1 E(-?[\d.]+) F60/);
						if (feed)
							return {
								...s,
								filament: { ...s.filament!, position: s.filament!.position! + Number(feed[1]) },
								gcodePosition: s.gcodePosition
									? { ...s.gcodePosition, e: s.gcodePosition.e + Number(feed[1]) }
									: null
							};
						if (op.script.startsWith('SET_HEATER_TEMPERATURE')) return { ...s, heaters };
						if (
							op.script.startsWith('PROBE_CALIBRATE') ||
							op.script.startsWith('Z_ENDSTOP_CALIBRATE')
						)
							return {
								...s,
								motion: { ...s.motion, calibration: true },
								zProbe: { ...s.zProbe!, active: true, z: 5 }
							};
						if (op.script.startsWith('TESTZ'))
							return {
								...s,
								zProbe: {
									...s.zProbe!,
									z: s.zProbe!.z! + Number(op.script.match(/Z=(-?[\d.]+)/)![1])
								}
							};
						if (op.script.startsWith('ACCEPT'))
							return {
								...s,
								motion: { ...s.motion, calibration: false },
								zProbe: {
									...s.zProbe!,
									active: false,
									pending: true,
									pendingOffset: 1.234,
									pendingKeys: ['bltouch.z_offset']
								}
							};
						if (op.script.startsWith('ABORT'))
							return {
								...s,
								motion: { ...s.motion, calibration: false },
								zProbe: { ...s.zProbe!, active: false }
							};
						if (op.script === 'TURN_OFF_HEATERS')
							return {
								...s,
								heaters: {
									bed: { ...s.heaters.bed, target: 0 },
									nozzle: { ...s.heaters.nozzle, target: 0 }
								}
							};
						if (op.script === 'M84') return { ...s, motion: { ...s.motion, homed: [] } };
						if (op.script.startsWith('G28'))
							return { ...s, motion: { ...s.motion, homed: ['x', 'y', 'z'] } };
						return s;
					});
				if (op.type === 'job')
					yield* SubscriptionRef.update(state, (s): MoonrakerSnapshot => {
						if (op.method === 'cancel' && behavior === 'cancelStillPrinting') return s;
						if (op.method === 'cancel' && behavior === 'newJobAfterCancel')
							return {
								...s,
								job: {
									...s.job,
									state: 'printing' as const,
									filename: 'new.gcode',
									runId: crypto.randomUUID()
								}
							};
						return {
							...s,
							job: {
								...s.job,
								state:
									op.method === 'pause'
										? 'paused'
										: op.method === 'cancel'
											? 'cancelled'
											: 'printing',
								filename: op.filename ?? s.job.filename,
								runId: op.method === 'start' ? crypto.randomUUID() : s.job.runId
							},
							heaters:
								op.method === 'cancel'
									? { bed: { current: 25, target: 0 }, nozzle: { current: 25, target: 0 } }
									: s.heaters
						};
					});
				if (behavior === 'resumeNewRun' && op.type === 'job' && op.method === 'resume')
					yield* SubscriptionRef.update(state, (s) => ({
						...s,
						job: { ...s.job, runId: crypto.randomUUID() }
					}));
				if (afterControl) yield* Effect.promise(afterControl);
			})
	});
	const db = SqliteClient.layer({ filename });
	const store = ActionStoreLive.pipe(Layer.provide(db));
	const printer = makePrinterService('moonraker').pipe(Layer.provideMerge(store));
	const core = MoonrakerBridgeLive.pipe(Layer.provideMerge(Layer.merge(printer, transport)));
	const mesh = LiveMeshServiceLive.pipe(
		Layer.provide(db),
		Layer.provide(store),
		Layer.provide(transport),
		Layer.provideMerge(core)
	);
	const baseJobs = JobServiceLive.pipe(
		Layer.provide(
			Layer.succeed(JobsConfig, {
				moonrakerUrl: '',
				checkUser: () => true,
				checkSlicerKey: (_id, _owner, _epoch, use) => use === 'upload' || printKeyValid
			})
		),
		Layer.provide(db),
		Layer.provideMerge(mesh)
	);
	const jobs = Layer.effect(
		JobService,
		Effect.map(JobService, (service) => ({ ...service, refresh: Effect.void }))
	).pipe(Layer.provideMerge(baseJobs));
	const actions = LiveActionServiceLive.pipe(
		Layer.provide(
			Layer.succeed(LiveActionSettings, {
				enabled: true,
				zEnabled: true,
				filamentEnabled,
				consoleEnabled,
				pidEnabled,
				target: 'fixture',
				observationMs: 10
			})
		),
		Layer.provideMerge(jobs),
		Layer.provideMerge(store),
		Layer.provideMerge(transport),
		Layer.provideMerge(db)
	);
	const runtime = ManagedRuntime.make(SlicerServiceLive.pipe(Layer.provideMerge(actions)));
	cleanup.push(() => runtime.dispose());
	const service = await runtime.runPromise(LiveActionService),
		p = await runtime.runPromise(PrinterService);
	const snapshot = () => runtime.runPromise(SubscriptionRef.get(p.state));
	await expect.poll(async () => (await snapshot()).connection).toBe('connected');
	const submit = (command: ActionRequest['command'], actor = owner, id = crypto.randomUUID()) =>
		runtime.runPromise(service.submit({ id, command }, actor));
	const finished = () =>
		expect.poll(async () => (await snapshot()).actions[0]?.status).not.toMatch(/queued|sending/);
	return {
		runtime,
		service,
		slicer: await runtime.runPromise(SlicerService),
		revokePrintKey: () => {
			printKeyValid = false;
		},
		state,
		operations,
		snapshot,
		submit,
		finished,
		printer: p,
		jobs: await runtime.runPromise(JobService),
		mesh: await runtime.runPromise(LiveMeshService),
		setAfterControl: (fn: () => Promise<void>) => {
			afterControl = fn;
		},
		setBehavior: (v: typeof behavior) => {
			behavior = v;
		},
		setRefresh: (fn: () => Promise<void>) => {
			beforeRefresh = fn;
		}
	};
}
it('persists and deduplicates submission across accounts, validates heater limits and observes targets', async () => {
	const f = await fixture(),
		id = crypto.randomUUID();
	await Promise.all([
		f.submit({ type: 'temperature', heater: 'bed', target: 40 }, owner, id),
		f.submit({ type: 'temperature', heater: 'bed', target: 40 }, owner, id)
	]);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect(f.operations).toHaveLength(1);
	await expect(
		f.submit({ type: 'temperature', heater: 'bed', target: 40 }, { ...owner, id: 'other' }, id)
	).rejects.toThrow('another command or account');
	await f.submit({ type: 'temperature', heater: 'nozzle', target: 290 });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect(f.operations).toHaveLength(1);
});
it('bounds admission and uses the same gate as other workflows', async () => {
	const f = await fixture();
	let release!: () => void;
	const paused = new Promise<void>((r) => {
		release = r;
	});
	f.setRefresh(() => paused);
	await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	await expect(f.submit({ type: 'home', axes: 'all' })).rejects.toThrow('pending');
	expect(printerAdmission(f.printer.state)).toBe(printerAdmission(f.printer.state));
	release();
	await f.finished();
	expect(f.operations).toHaveLength(1);
});
it('revalidates position, authorization and generation before dispatch', async () => {
	const f = await fixture();
	f.setRefresh(async () => {
		await f.runtime.runPromise(
			SubscriptionRef.update(f.state, (s) => ({
				...s,
				motion: { ...s.motion, position: { ...s.motion.position, x: 101 } }
			}))
		);
	});
	await f.submit({ type: 'move', target: { x: 110 }, expectedPosition: { x: 100, y: 100, z: 20 } });
	await f.finished();
	expect(f.operations).toHaveLength(0);
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	let valid = true;
	f.setRefresh(async () => {
		valid = false;
	});
	await f.submit({ type: 'home', axes: 'all' }, { ...owner, authorized: () => valid });
	await f.finished();
	expect(f.operations).toHaveLength(0);
});
it('quarantines lost acknowledgements persistently and requires owner recovery without replay', async () => {
	const f = await fixture();
	f.setBehavior('drop');
	await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	await f.finished();
	const s = await f.snapshot();
	expect(s.actions[0].status).toBe('unknown');
	expect(s.liveRecovery).toBeTruthy();
	expect(await f.runtime.runPromise(yieldRows())).toHaveLength(1);
	await expect(f.submit({ type: 'home', axes: 'all' })).rejects.toThrow('unknown outcome');
	await expect(
		f.runtime.runPromise(f.service.recover(s.actions[0].id, { ...owner, role: 'operator' }))
	).rejects.toThrow('owner');
	await f.runtime.runPromise(f.service.recover(s.actions[0].id, owner));
	expect((await f.snapshot()).liveRecovery).toBeNull();
	expect(f.operations).toHaveLength(1);
});
function yieldRows() {
	return Effect.gen(function* () {
		const sql = yield* SqlClient;
		return yield* sql`SELECT * FROM live_action_reservation`;
	});
}
it('requires observed state after acknowledgement', async () => {
	const f = await fixture();
	f.setBehavior('unobserved');
	await f.submit({ type: 'temperature', heater: 'bed', target: 40 });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect(f.operations).toHaveLength(1);
});
it('uses relative physical deltas and restores modal positioning without returning the toolhead', () => {
	expect(
		movementScript({
			type: 'move',
			target: { x: 110, z: 21 },
			expectedPosition: { x: 100, y: 100, z: 20 }
		})
	).toBe(
		'SAVE_GCODE_STATE NAME=perilune_manual_move\nG91\nG1 X10.000 Z1.000 F300\nM400\nRESTORE_GCODE_STATE NAME=perilune_manual_move'
	);
});

it('retains the reservation after a backend restart and never resumes work', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'perilune-live-actions-'));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));
	const filename = join(directory, 'test.sqlite');
	const first = await fixture(filename);
	first.setBehavior('drop');
	await first.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	await first.finished();
	const original = (await first.snapshot()).liveRecovery;
	await first.runtime.dispose();
	const second = await fixture(filename);
	expect((await second.snapshot()).liveRecovery).toEqual(original);
	expect(second.operations).toHaveLength(0);
	await expect(second.submit({ type: 'home', axes: 'all' })).rejects.toThrow('unknown outcome');
});
it('refuses recovery while motion or a print is active', async () => {
	const f = await fixture();
	f.setBehavior('drop');
	await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	await f.finished();
	const id = (await f.snapshot()).liveRecovery!.id;
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({ ...s, motion: { ...s.motion, busy: true } }))
	);
	await expect(f.runtime.runPromise(f.service.recover(id, owner))).rejects.toThrow(
		'stopped and idle'
	);
	expect((await f.snapshot()).liveRecovery?.id).toBe(id);
});

it('starts a catalog-bound live job, protects job identity, and restores independent cancel targets', async () => {
	const f = await fixture(),
		fileId = 'a'.repeat(64);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.jobs.state, (s) => ({
			...s,
			files: [
				{
					id: fileId,
					name: 'test.gcode',
					source: 'moonraker' as const,
					size: 42,
					modified: 1,
					metadata: null
				}
			]
		}))
	);
	await f.submit({ type: 'start', fileId });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	const expectedJob = {
		filename: 'test.gcode',
		runId: (await f.runtime.runPromise(SubscriptionRef.get(f.state))).job.runId!
	};
	await f.submit({ type: 'pause', expectedJob });
	await f.finished();
	expect((await f.runtime.runPromise(SubscriptionRef.get(f.state))).job.state).toBe('paused');
	await f.submit({ type: 'resume', expectedJob });
	await f.finished();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			heaters: { bed: { current: 25, target: 40 }, nozzle: { current: 25, target: 50 } }
		}))
	);
	await f.submit({ type: 'cancel', expectedJob, coolBed: false, coolNozzle: true });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect((await f.runtime.runPromise(SubscriptionRef.get(f.state))).heaters).toMatchObject({
		bed: { target: 40 },
		nozzle: { target: 0 }
	});
	const count = f.operations.length;
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			job: { ...s.job, state: 'printing' as const, runId: crypto.randomUUID() }
		}))
	);
	await f.submit({ type: 'pause', expectedJob });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect(f.operations).toHaveLength(count);
});
for (const behavior of [
	'drop',
	'dropAfterCancel',
	'newJobAfterCancel',
	'cancelStillPrinting'
] as const)
	it(`quarantines cancel ${behavior} without replay or unsafe restoration`, async () => {
		const f = await fixture(),
			runId = crypto.randomUUID();
		await f.runtime.runPromise(
			SubscriptionRef.update(f.state, (s) => ({
				...s,
				job: { ...s.job, state: 'printing' as const, filename: 'test.gcode', runId }
			}))
		);
		f.setBehavior(behavior);
		await f.submit({
			type: 'cancel',
			expectedJob: { filename: 'test.gcode', runId },
			coolBed: false,
			coolNozzle: false
		});
		await f.finished();
		expect((await f.snapshot()).actions[0].status).toBe('unknown');
		expect(f.operations).toHaveLength(behavior === 'dropAfterCancel' ? 2 : 1);
	});
it('persists unexpected transport defects and clears the matching snapshot pending state on recovery', async () => {
	const f = await fixture();
	f.setBehavior('defect');
	const id = crypto.randomUUID();
	await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true }, owner, id);
	await f.finished();
	expect(
		(await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true }, owner, id)).status
	).toBe('unknown');
	await f.runtime.runPromise(
		SubscriptionRef.update(f.printer.state, (s) => ({
			...s,
			actions: s.actions.map((a) => ({ ...a, status: 'sending' as const }))
		}))
	);
	await f.runtime.runPromise(f.service.recover(id, owner));
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).liveRecovery).toBeNull();
});

it('serializes concurrent basic and mesh admission through the same reservation gate', async () => {
	const f = await fixture();
	let release!: () => void, entered!: () => void;
	const ready = new Promise<void>((r) => {
		entered = r;
	});
	const held = f.runtime.runPromise(
		printerAdmission(f.printer.state).withPermits(1)(
			Effect.promise(() => {
				entered();
				return new Promise<void>((r) => {
					release = r;
				});
			})
		)
	);
	await ready;
	const basic = f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	const probeId = crypto.randomUUID();
	const mesh = f.runtime.runPromise(
		f.mesh.submit(
			{ id: probeId, command: { type: 'meshProbeBegin', probeId, confirmed: true } },
			owner
		)
	);
	const results = Promise.allSettled([basic, mesh]);
	release();
	await held;
	const [a, b] = await results;
	expect(a.status).toBe('fulfilled');
	expect(b.status).toBe('rejected');
	if (b.status === 'rejected') expect(b.reason.message).toMatch(/pending/);
	await f.finished();
	expect(f.operations).toHaveLength(1);
});

it('emergency epoch prevents heater restoration after a delayed cancel acknowledgement', async () => {
	const f = await fixture();
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			job: {
				...s.job,
				state: 'printing' as const,
				filename: 'test.gcode',
				runId: crypto.randomUUID()
			},
			heaters: { bed: { current: 25, target: 40 }, nozzle: { current: 25, target: 50 } }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).job.state).toBe('printing');
	const job = (await f.snapshot()).job;
	f.setAfterControl(() => held);
	await f.submit({
		type: 'cancel',
		expectedJob: { filename: job.filename!, runId: job.runId! },
		coolBed: false,
		coolNozzle: false
	});
	await expect.poll(() => f.operations.length).toBe(1);
	printerInterlock(f.printer.state).interrupt();
	release();
	await f.finished();
	expect(f.operations).toHaveLength(1);
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
});

async function hotFilament(f: Awaited<ReturnType<typeof fixture>>) {
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			heaters: { ...s.heaters, nozzle: { current: 210, target: 210 } }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).heaters.nozzle.current).toBe(210);
}
it('live measured extrusion acknowledges travel before accepting a measurement and retains an unapplied proposal', async () => {
	const f = await fixture();
	await hotFilament(f);
	const id = crypto.randomUUID();
	const command = {
		type: 'extrusionBegin' as const,
		runId: id,
		rotationDistance: 7.5,
		before: 70,
		confirmed: true
	};
	await f.submit(command, owner, id);
	await f.finished();
	expect((await f.snapshot()).extrusion.session?.stage).toBe('measure');
	expect(f.operations).toHaveLength(1);
	expect(f.operations[0]).toMatchObject({ script: expect.stringContaining('G1 E50 F60') });
	await f.submit(command, owner, id);
	expect(f.operations).toHaveLength(1);
	await expect(
		f.submit({ type: 'move', target: { x: 102 }, expectedPosition: { x: 100, y: 100, z: 20 } })
	).rejects.toThrow(/owns/);
	await f.submit({ type: 'extrusionMeasure', runId: id, after: 22 });
	await f.finished();
	expect((await f.snapshot()).extrusion.session?.proposal?.proposed).toBe(7.2);
	await f.submit({ type: 'extrusionFinish', runId: id, coolNozzle: true });
	await f.finished();
	expect((await f.snapshot()).extrusion.session?.stage).toBe('finished');
	expect((await f.snapshot()).heaters.nozzle.target).toBe(0);
});
it('rejects cold, unsupported tool and over-limit live extrusion without dispatch', async () => {
	const f = await fixture();
	const submit = () =>
		f.submit({
			type: 'extrusionBegin',
			runId: crypto.randomUUID(),
			rotationDistance: 7.5,
			before: 70,
			confirmed: true
		});
	await submit();
	await f.finished();
	expect(f.operations).toHaveLength(0);
	await hotFilament(f);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			filament: { ...s.filament!, maxDistance: 25 }
		}))
	);
	await submit();
	await f.finished();
	expect(f.operations).toHaveLength(0);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			filament: { ...s.filament!, maxDistance: 50, active: 'extruder1' }
		}))
	);
	await submit();
	await f.finished();
	expect(f.operations).toHaveLength(0);
});
it('lost extrusion acknowledgement keeps recovery locked and is never replayed', async () => {
	const f = await fixture();
	await hotFilament(f);
	f.setBehavior('drop');
	const id = crypto.randomUUID(),
		command = { type: 'extrusionFeed' as const, runId: id, distance: 5 as const, confirmed: true };
	await f.submit(command, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).liveRecovery?.id).toBe(id);
	await f.submit(command, owner, id);
	expect(f.operations).toHaveLength(1);
});
it('an emergency during an extrusion acknowledgement keeps the result unknown', async () => {
	const f = await fixture();
	await hotFilament(f);
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	f.setAfterControl(() => held);
	await f.submit({
		type: 'extrusionFeed',
		runId: crypto.randomUUID(),
		distance: 5,
		confirmed: true
	});
	await expect.poll(() => f.operations.length).toBe(1);
	printerInterlock(f.printer.state).interrupt();
	release();
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
});
it('restarting a durable measured session interrupts it without replaying movement', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'perilune-live-filament-'));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, 'state.sqlite');
	const a = await fixture(file);
	await hotFilament(a);
	const id = crypto.randomUUID();
	await a.submit({
		type: 'extrusionBegin',
		runId: id,
		rotationDistance: 7.5,
		before: 70,
		confirmed: true
	});
	await a.finished();
	await a.runtime.dispose();
	const b = await fixture(file);
	expect((await b.snapshot()).extrusion.session).toMatchObject({ id, stage: 'interrupted' });
	expect(b.operations).toHaveLength(0);
	await b.submit({ type: 'extrusionMeasure', runId: id, after: 22 });
	await b.finished();
	expect((await b.snapshot()).actions[0].status).toBe('failed');
	expect(b.operations).toHaveLength(0);
});
it('preserves measurement ownership and interrupts a revoked owner after movement', async () => {
	const f = await fixture();
	await hotFilament(f);
	let allowed = true;
	const actor = { ...owner, authorized: () => allowed },
		id = crypto.randomUUID();
	await f.submit(
		{ type: 'extrusionBegin', runId: id, rotationDistance: 7.5, before: 70, confirmed: true },
		actor
	);
	await f.finished();
	await f.submit({ type: 'extrusionMeasure', runId: id, after: 22 }, { ...owner, id: 'other' });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect((await f.snapshot()).extrusion.session?.stage).toBe('measure');
	allowed = false;
	await expect.poll(async () => (await f.snapshot()).extrusion.session?.stage).toBe('interrupted');
	expect(f.operations).toHaveLength(1);
});
it('idle session checkpoint failure retains worker liveness and only retries storage', async () => {
	const f = await fixture();
	await hotFilament(f);
	let allowed = true;
	const id = crypto.randomUUID();
	await f.submit(
		{ type: 'extrusionBegin', runId: id, rotationDistance: 7.5, before: 70, confirmed: true },
		{ ...owner, authorized: () => allowed }
	);
	await f.finished();
	const sql = await f.runtime.runPromise(SqlClient);
	await f.runtime.runPromise(sql`DROP TABLE live_filament_state`);
	allowed = false;
	await expect.poll(async () => (await f.snapshot()).storage).toBe('degraded');
	expect((await f.snapshot()).extrusion.session?.stage).toBe('interrupted');
	await f.runtime.runPromise(
		sql`CREATE TABLE live_filament_state(target TEXT PRIMARY KEY,state TEXT NOT NULL)`
	);
	await expect.poll(async () => (await f.snapshot()).storage).toBe('healthy');
	await f.submit({ type: 'cooldown' });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect(f.operations).toHaveLength(2);
});

it('live filament requires its own explicit enablement', async () => {
	const f = await fixture(':memory:', false);
	await hotFilament(f);
	await expect(
		f.submit({ type: 'extrusionFeed', runId: crypto.randomUUID(), distance: 5, confirmed: true })
	).rejects.toThrow(/disabled/);
	expect(f.operations).toHaveLength(0);
});
async function zReady(f: Awaited<ReturnType<typeof fixture>>) {
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			availableObjects: [...s.availableObjects, 'manual_probe'],
			zProbe: {
				method: 'probe' as const,
				active: false,
				z: 20,
				offset: [-24, -13] as [number, number],
				pending: false,
				pendingOffset: null,
				configuredOffset: 1.25,
				setting: 'probe.z_offset',
				pendingKeys: []
			}
		}))
	);
	await expect.poll(async () => (await f.snapshot()).zProbe?.method).toBe('probe');
}
it('live Z helper reconciles begin/adjust/accept and stages a result without saving configuration', async () => {
	const f = await fixture();
	await zReady(f);
	const id = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run: id, confirmed: true });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session).toMatchObject({
		id,
		stage: 'active',
		version: 0,
		z: 5,
		previousOffset: 1.25,
		setting: 'probe.z_offset'
	});
	await f.submit({ type: 'zProbeAdjust', run: id, version: 0, expectedZ: 5, delta: -0.1 });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session).toMatchObject({ version: 1, z: 4.9 });
	await f.submit({ type: 'zProbeAccept', run: id, version: 1, expectedZ: 4.9, confirmed: true });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session).toMatchObject({
		stage: 'staged',
		candidate: 1.234,
		paperZ: 4.9
	});
	expect(f.operations).toHaveLength(3);
	expect(f.operations.some((o) => 'script' in o && o.script.includes('SAVE_CONFIG'))).toBe(false);
});
it('live Z rejects stale height/version and other operators then allows explicit abort', async () => {
	const f = await fixture();
	await zReady(f);
	const run = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run, confirmed: true });
	await f.finished();
	await f.submit({ type: 'zProbeAdjust', run, version: 0, expectedZ: 4, delta: -0.1 });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	await f.submit(
		{ type: 'zProbeAdjust', run, version: 0, expectedZ: 5, delta: -0.1 },
		{ ...owner, id: 'other' }
	);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect(f.operations).toHaveLength(1);
	await f.submit({ type: 'zProbeAbort', run, version: 0, confirmed: true });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session?.stage).toBe('aborted');
	expect((await f.snapshot()).motion.calibration).toBe(false);
});
it('live Z does not begin with pending settings or a probe path outside bounds', async () => {
	const f = await fixture();
	await zReady(f);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({ ...s, zProbe: { ...s.zProbe!, pending: true } }))
	);
	await f.submit({ type: 'zProbeBegin', run: crypto.randomUUID(), confirmed: true });
	await f.finished();
	expect(f.operations).toHaveLength(0);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			zProbe: { ...s.zProbe!, pending: false },
			motion: { ...s.motion, position: { ...s.motion.position, x: 0 } }
		}))
	);
	await f.submit({ type: 'zProbeBegin', run: crypto.randomUUID(), confirmed: true });
	await f.finished();
	expect(f.operations).toHaveLength(0);
});
it('lost probe acknowledgement never claims accepted height or replays the helper', async () => {
	const f = await fixture();
	await zReady(f);
	const run = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run, confirmed: true });
	await f.finished();
	f.setBehavior('drop');
	const id = crypto.randomUUID(),
		command = {
			type: 'zProbeAccept' as const,
			run,
			version: 0,
			expectedZ: 5,
			confirmed: true as const
		};
	await f.submit(command, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).liveZ?.session?.stage).toBe('interrupted');
	await f.submit(command, owner, id);
	expect(f.operations).toHaveLength(2);
});
it('live Z restart and externally ended helper never resume a paper test', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'perilune-z-'));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, 'state.sqlite');
	const a = await fixture(file);
	await zReady(a);
	const run = crypto.randomUUID();
	await a.submit({ type: 'zProbeBegin', run, confirmed: true });
	await a.finished();
	await a.runtime.dispose();
	const b = await fixture(file);
	expect((await b.snapshot()).liveZ?.session).toMatchObject({ id: run, stage: 'interrupted' });
	expect(b.operations).toHaveLength(0);
	await zReady(b);
	await b.submit({ type: 'zProbeBegin', run: crypto.randomUUID(), confirmed: true });
	await b.finished();
	await b.runtime.runPromise(
		SubscriptionRef.update(b.state, (s) => ({
			...s,
			motion: { ...s.motion, calibration: false },
			zProbe: { ...s.zProbe!, active: false }
		}))
	);
	await expect.poll(async () => (await b.snapshot()).liveZ?.session?.stage).toBe('interrupted');
	expect((await b.snapshot()).motion.calibration).toBe(false);
});
it('owned Z abort stays available if a heater target or busy state changes externally', async () => {
	const f = await fixture();
	await zReady(f);
	const run = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run, confirmed: true });
	await f.finished();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			heaters: { ...s.heaters, nozzle: { current: 30, target: 200 } },
			motion: { ...s.motion, busy: true }
		}))
	);
	await f.submit({ type: 'zProbeAbort', run, version: 0, confirmed: true });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect((await f.snapshot()).liveZ?.session?.stage).toBe('aborted');
});
it('resolved pending Z results allow a fresh calibration without claiming they remain pending', async () => {
	const f = await fixture();
	await zReady(f);
	const run = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run, confirmed: true });
	await f.finished();
	await f.submit({ type: 'zProbeAccept', run, version: 0, expectedZ: 5, confirmed: true });
	await f.finished();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			zProbe: { ...s.zProbe!, pending: false, pendingOffset: null, pendingKeys: [] }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).liveZ?.session?.stage).toBe('resolved');
	await f.submit({ type: 'zProbeBegin', run: crypto.randomUUID(), confirmed: true });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
});

it('live Z coarse steps retain fresh version, observed position and configured travel validation', async () => {
	const f = await fixture();
	await zReady(f);
	const run = crypto.randomUUID();
	await f.submit({ type: 'zProbeBegin', run, confirmed: true });
	await f.finished();
	await f.submit({ type: 'zProbeAdjust', run, version: 0, expectedZ: 5, delta: -1 });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session).toMatchObject({ version: 1, z: 4 });
	await f.submit({ type: 'zProbeAdjust', run, version: 1, expectedZ: 4, delta: -0.5 });
	await f.finished();
	expect((await f.snapshot()).liveZ?.session).toMatchObject({ version: 2, z: 3.5 });
	const count = f.operations.length;
	await f.submit({ type: 'zProbeAdjust', run, version: 1, expectedZ: 4, delta: -1 });
	await f.finished();
	expect(f.operations).toHaveLength(count);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			motion: { ...s.motion, limits: { ...s.motion.limits, z: { min: 3, max: 250 } } }
		}))
	);
	await f.submit({ type: 'zProbeAdjust', run, version: 2, expectedZ: 3.5, delta: -1 });
	await f.finished();
	expect(f.operations).toHaveLength(count);
	expect((await f.snapshot()).actions[0].message).toContain('travel');
});

it('runs reviewed console scripts through shared admission and keeps uncertain execution locked without replay', async () => {
	const f = await fixture(':memory:', true, true);
	const id = crypto.randomUUID();
	await f.submit({ type: 'console', script: 'M105\nM114' }, owner, id);
	await f.finished();
	expect(f.operations).toEqual([{ type: 'controlScript', script: 'M105\nM114\nM400' }]);
	expect((await f.snapshot()).actions[0]).toMatchObject({
		status: 'completed',
		message: expect.stringContaining('acknowledged')
	});
	await f.submit({ type: 'console', script: 'M105\nM114' }, owner, id);
	expect(f.operations).toHaveLength(1);
	f.setBehavior('drop');
	await f.submit({ type: 'console', script: 'M105' });
	await f.finished();
	expect((await f.snapshot()).liveRecovery).not.toBeNull();
	expect((await f.snapshot()).actions[0]?.status).toBe('unknown');
	await expect(f.submit({ type: 'home', axes: 'all' })).rejects.toThrow('unknown');
	expect(f.operations).toHaveLength(2);
});
it('requires console opt-in and refuses lifecycle scripts before physical dispatch', async () => {
	const disabled = await fixture();
	await expect(disabled.submit({ type: 'console', script: 'M105' })).rejects.toThrow('disabled');
	const f = await fixture(':memory:', true, true);
	for (const script of ['SAVE_CONFIG', 'RESTART', 'PROBE_CALIBRATE', 'N10 M112*12', 'M24']) {
		await f.submit({ type: 'console', script });
		await f.finished();
		expect((await f.snapshot()).actions[0]?.status).toBe('failed');
	}
	expect(f.operations).toHaveLength(0);
});

async function slicerFixture() {
	const f = await fixture();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.jobs.state, (s) => ({
			...s,
			files: [
				{
					id: 'a'.repeat(64),
					name: 'test.gcode',
					source: 'moonraker' as const,
					size: 42,
					modified: 1,
					metadata: null
				}
			]
		}))
	);
	const key = await f.runtime.runPromise(f.jobs.issueKey('owner', 0, 'Print', true));
	return { ...f, start: () => f.runtime.runPromise(f.slicer.start(key.token, 'test.gcode')) };
}
it('native slicer start uses the live worker once and waits for observed printing', async () => {
	const f = await slicerFixture();
	const [a, b] = await Promise.all([f.start(), f.start()]);
	expect(a.id).toBe(b.id);
	expect(a.status).toBe('completed');
	expect(await f.runtime.runPromise(jobOwner((await f.snapshot()).job.runId))).toBe(owner.id);
	expect(f.operations.filter((op) => op.type === 'job' && op.method === 'start')).toHaveLength(1);
});
it('native slicer start never replays a lost live acknowledgement', async () => {
	const f = await slicerFixture();
	f.setBehavior('drop');
	await expect(f.start()).rejects.toThrow(/unknown/);
	expect(await f.runtime.runPromise(jobOwner((await f.snapshot()).job.runId))).toBeNull();
	f.setBehavior('normal');
	await expect(f.start()).rejects.toThrow(/unknown/);
	expect(f.operations.filter((op) => op.type === 'job' && op.method === 'start')).toHaveLength(1);
});
it('native slicer keys are rechecked between admission and live dispatch', async () => {
	const f = await slicerFixture();
	f.setRefresh(async () => {
		f.revokePrintKey();
	});
	await expect(f.start()).rejects.toThrow(/failed/);
	expect(f.operations.filter((op) => op.type === 'job' && op.method === 'start')).toHaveLength(0);
});

async function pausedFixture() {
	const f = await fixture();
	const expectedJob = { filename: 'paused.gcode', runId: crypto.randomUUID() };
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			job: { ...s.job, ...expectedJob, state: 'paused' as const }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).job.state).toBe('paused');
	return { ...f, expectedJob };
}
it('completes an acknowledged staged resume without replaying or claiming printing', async () => {
	const f = await pausedFixture();
	f.setBehavior('stagedResume');
	await f.submit({ type: 'resume', expectedJob: f.expectedJob });
	await f.finished();
	expect((await f.snapshot()).actions[0]).toMatchObject({
		status: 'completed',
		message: expect.stringContaining('print remains paused')
	});
	expect((await f.snapshot()).liveRecovery).toBeNull();
	expect((await f.snapshot()).job.state).toBe('paused');
	expect(f.operations).toHaveLength(1);
	f.setBehavior('normal');
	await f.submit({ type: 'resume', expectedJob: f.expectedJob });
	await f.finished();
	expect((await f.snapshot()).job.state).toBe('printing');
	expect(f.operations).toHaveLength(2);
});
it('does not infer staged-resume success from a lost acknowledgement or a different run', async () => {
	for (const behavior of ['drop', 'resumeNewRun'] as const) {
		const f = await pausedFixture();
		f.setBehavior(behavior);
		await f.submit({ type: 'resume', expectedJob: f.expectedJob });
		await f.finished();
		expect((await f.snapshot()).actions[0].status).toBe('unknown');
		expect((await f.snapshot()).liveRecovery).toBeTruthy();
	}
});
it('waits for staged-resume motion to stop before accepting the paused outcome', async () => {
	const f = await pausedFixture();
	f.setBehavior('stagedResume');
	let queries = 0;
	f.setRefresh(async () => {
		queries++;
		await f.runtime.runPromise(
			SubscriptionRef.update(f.state, (s) => ({
				...s,
				motion: { ...s.motion, busy: queries === 2 }
			}))
		);
	});
	await f.submit({ type: 'resume', expectedJob: f.expectedJob });
	await f.finished();
	expect(queries).toBeGreaterThanOrEqual(3);
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect(f.operations).toHaveLength(1);
});
it('keeps recovery for a still-moving or changed-file paused resume', async () => {
	for (const variant of ['busy', 'filename'] as const) {
		const f = await pausedFixture();
		f.setBehavior('stagedResume');

		let queries = 0;
		f.setRefresh(async () => {
			if (++queries < 2) return;
			await f.runtime.runPromise(
				SubscriptionRef.update(f.state, (s) => ({
					...s,
					motion: { ...s.motion, busy: variant === 'busy' },
					job: { ...s.job, filename: variant === 'filename' ? 'different.gcode' : s.job.filename }
				}))
			);
		});
		await f.submit({
			type: 'resume',
			expectedJob: f.expectedJob
		});
		await f.finished();
		expect((await f.snapshot()).actions[0].status).toBe('unknown');
		expect((await f.snapshot()).liveRecovery).toBeTruthy();
		expect(f.operations).toHaveLength(1);
	}
});

it('rejects missing resume run identity before physical dispatch', async () => {
	for (const runId of [null, '']) {
		const f = await pausedFixture();
		await expect(
			f.submit({ type: 'resume', expectedJob: { ...f.expectedJob, runId } })
		).rejects.toThrow(/run identity/);
		expect(f.operations).toHaveLength(0);
	}
});
it('allows only an explicitly owner-reviewed same-file paused Resume to clear recovery without replay', async () => {
	const f = await pausedFixture();
	f.setBehavior('drop');
	await f.submit({ type: 'resume', expectedJob: f.expectedJob });
	await f.finished();
	const id = (await f.snapshot()).liveRecovery!.id;
	await expect(f.runtime.runPromise(f.service.recover(id, owner))).rejects.toThrow(
		/stopped and idle/
	);
	const review = { filename: f.expectedJob.filename, runId: f.expectedJob.runId };
	await expect(
		f.runtime.runPromise(f.service.recover(id, { ...owner, role: 'operator' }, review))
	).rejects.toThrow(/owner/);
	await expect(
		f.runtime.runPromise(f.service.recover(id, owner, { ...review, runId: crypto.randomUUID() }))
	).rejects.toThrow(/stopped and idle/);
	await f.runtime.runPromise(f.service.recover(id, owner, review));
	expect((await f.snapshot()).liveRecovery).toBeNull();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect(f.operations).toHaveLength(1);
});
it('keeps other unknown commands locked while paused and fences a reviewed changed file or expired owner', async () => {
	const f = await fixture();
	f.setBehavior('drop');
	await f.submit({ type: 'releaseMotors', axes: 'all', confirmed: true });
	await f.finished();
	const id = (await f.snapshot()).liveRecovery!.id;
	const review = { filename: 'paused.gcode', runId: crypto.randomUUID() };
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			job: { ...s.job, ...review, state: 'paused' as const }
		}))
	);
	await expect(f.runtime.runPromise(f.service.recover(id, owner, review))).rejects.toThrow(
		/stopped and idle/
	);
	const resumed = await pausedFixture();
	resumed.setBehavior('drop');
	await resumed.submit({ type: 'resume', expectedJob: resumed.expectedJob });
	await resumed.finished();
	const rid = (await resumed.snapshot()).liveRecovery!.id;
	await resumed.runtime.runPromise(
		SubscriptionRef.update(resumed.state, (s) => ({
			...s,
			job: { ...s.job, filename: 'different.gcode' }
		}))
	);
	await expect(
		resumed.runtime.runPromise(
			resumed.service.recover(rid, owner, { ...resumed.expectedJob, filename: 'different.gcode' })
		)
	).rejects.toThrow(/stopped and idle/);
	await expect(
		resumed.runtime.runPromise(
			resumed.service.recover(rid, { ...owner, authorized: () => false }, resumed.expectedJob)
		)
	).rejects.toThrow(/owner/);
});
it('restores the durable resume filename and requires owner attestation against the new process view after restart', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'perilune-paused-recovery-'));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const filename = join(dir, 'state.sqlite');
	const first = await fixture(filename);
	const original = { filename: 'paused.gcode', runId: crypto.randomUUID() };
	await first.runtime.runPromise(
		SubscriptionRef.update(first.state, (s) => ({
			...s,
			job: { ...s.job, ...original, state: 'paused' as const }
		}))
	);
	await expect.poll(async () => (await first.snapshot()).job.state).toBe('paused');
	first.setBehavior('drop');
	await first.submit({ type: 'resume', expectedJob: original });
	await first.finished();
	const id = (await first.snapshot()).liveRecovery!.id;
	await first.runtime.dispose();
	const next = await fixture(filename);
	const current = { filename: original.filename, runId: crypto.randomUUID() };
	await next.runtime.runPromise(
		SubscriptionRef.update(next.state, (s) => ({
			...s,
			job: { ...s.job, ...current, state: 'paused' as const }
		}))
	);
	expect((await next.snapshot()).liveRecovery?.resumeFilename).toBe(original.filename);
	await expect(next.runtime.runPromise(next.service.recover(id, owner))).rejects.toThrow(
		/stopped and idle/
	);
	await next.runtime.runPromise(next.service.recover(id, owner, current));
	expect((await next.snapshot()).liveRecovery).toBeNull();
	expect((await next.snapshot()).actions[0].status).toBe('unknown');
	expect(next.operations).toHaveLength(0);
});

const pidCommand = {
	type: 'pidCalibrate',
	heater: 'nozzle',
	target: 200,
	confirmed: true
} as const;
it('requires owner opt-in for PID and stages verified parameters without saving configuration', async () => {
	const disabled = await fixture();
	await expect(disabled.submit(pidCommand)).rejects.toThrow();
	const f = await fixture(':memory:', true, false, true);
	await expect(f.submit(pidCommand, { ...owner, role: 'operator' })).rejects.toThrow();
	const id = crypto.randomUUID();
	await f.submit(pidCommand, owner, id);
	await f.submit(pidCommand, owner, id);
	await f.finished();
	expect(f.operations).toEqual([{ type: 'pidCalibrate', heater: 'nozzle', target: 200 }]);
	expect((await f.snapshot()).pid?.run).toMatchObject({
		id,
		stage: 'staged',
		parameters: { kp: 20, ki: 1.2, kd: 80 }
	});
	expect((await f.snapshot()).liveMesh?.pendingConfig).toBe(true);
});
it('rechecks PID readiness at dispatch and does not heat after targets change', async () => {
	const f = await fixture(':memory:', true, false, true);
	f.setRefresh(async () => {
		await f.runtime.runPromise(
			SubscriptionRef.update(f.state, (s) => ({
				...s,
				heaters: { ...s.heaters, bed: { current: 25, target: 60 } }
			}))
		);
	});
	await f.submit(pidCommand);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect(f.operations).toHaveLength(0);
});
it('retains unknown PID outcomes without replaying heating after a lost acknowledgement', async () => {
	const f = await fixture(':memory:', true, false, true);
	f.setBehavior('drop');
	const id = crypto.randomUUID();
	await f.submit(pidCommand, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).pid?.run?.stage).toBe('interrupted');
	await f.submit(pidCommand, owner, id);
	expect(f.operations).toHaveLength(1);
	await expect(f.submit(pidCommand)).rejects.toThrow();
});

it('interrupts the PID checkpoint after an unexpected transport defect', async () => {
	const f = await fixture(':memory:', true, false, true);
	f.setBehavior('defect');
	await f.submit(pidCommand);
	await f.finished();
	expect((await f.snapshot()).pid?.run?.stage).toBe('interrupted');
	expect((await f.snapshot()).motion.calibration).toBe(false);
	expect((await f.snapshot()).liveRecovery).not.toBeNull();
	expect(f.operations).toHaveLength(1);
});

it('restores interrupted PID state after restart without reheating and permits inspected recovery', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'perilune-pid-'));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));
	const filename = join(directory, 'test.sqlite');
	const first = await fixture(filename, true, false, true);
	first.setBehavior('defect');
	await first.submit(pidCommand);
	await first.finished();
	const id = (await first.snapshot()).liveRecovery!.id;
	await first.runtime.dispose();
	const second = await fixture(filename, true, false, true);
	expect((await second.snapshot()).pid?.run?.stage).toBe('interrupted');
	expect(second.operations).toHaveLength(0);
	await second.runtime.runPromise(second.service.recover(id, owner));
	expect((await second.snapshot()).liveRecovery).toBeNull();
	await second.submit({ type: 'temperature', heater: 'bed', target: 40 });
	await second.finished();
	expect(second.operations).toHaveLength(1);
	expect(second.operations[0].type).toBe('controlScript');
});
it('fences a late PID completion after emergency stop without saving or replaying', async () => {
	const f = await fixture(':memory:', true, false, true);
	let release!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	f.setAfterControl(() => held);
	const id = crypto.randomUUID();
	await f.submit(pidCommand, owner, id);
	await expect.poll(async () => (await f.snapshot()).pid?.run?.stage).toBe('running');
	await expect(f.submit({ type: 'temperature', heater: 'bed', target: 40 })).rejects.toThrow();
	printerInterlock(f.printer.state).interrupt();
	release();
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).pid?.run).toMatchObject({ stage: 'interrupted', parameters: null });
	await f.submit(pidCommand, owner, id);
	expect(f.operations).toHaveLength(1);
});

for (const before of [undefined, null, 'previous', 'new-history'] as const) {
	it(`persists durable slicer ownership only with a verified new history cursor (before=${before})`, async () => {
		const f = await slicerFixture();
		await f.runtime.runPromise(
			SubscriptionRef.update(f.state, (s) => ({ ...s, historyCursor: before }))
		);
		f.setAfterControl(async () => {
			await f.runtime.runPromise(
				SubscriptionRef.update(f.state, (s) => ({
					...s,
					historyCursor: 'new-history',
					job: { ...s.job, historyKey: 'new-history' }
				}))
			);
		});
		const result = await f.start();
		expect(result.status).toBe('completed');
		const key = (await f.snapshot()).job.runId;
		expect(await f.runtime.runPromise(jobOwner(key, 'new-history'))).toBe(owner.id);
		expect(await f.runtime.runPromise(jobOwner('restarted-process', 'new-history'))).toBe(
			before === undefined || before === 'new-history' ? null : owner.id
		);
	});
}

async function prepareSwap(f: Awaited<ReturnType<typeof fixture>>, paused = false) {
	const settings = {
		revision: 7,
		fingerprint: 'a'.repeat(64),
		mode: 'printer',
		changeMacro: 'M600',
		resumeMacro: 'RESUME',
		reviewed: true
	};
	const sql = await f.runtime.runPromise(SqlClient);
	const target = createHash('sha256').update('fixture').digest('hex');
	await f.runtime.runPromise(
		sql`INSERT INTO filament_change_settings(target,revision,value) VALUES(${target},7,${JSON.stringify(settings)}) ON CONFLICT(target) DO UPDATE SET value=excluded.value,revision=7`
	);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			paused,
			filamentChange: {
				fingerprint: settings.fingerprint,
				macros: ['M600'],
				m600: true,
				pauseResume: true,
				findings: []
			},
			availableObjects: [...s.availableObjects, 'pause_resume', 'gcode_macro M600'],
			job: {
				...s.job,
				state: paused ? ('paused' as const) : ('printing' as const),
				filename: 'swap.gcode',
				runId: 'swap-print'
			},
			motion: { ...s.motion, busy: !paused },
			heaters: { ...s.heaters, nozzle: { current: 200, target: 200 } }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).job.runId).toBe('swap-print');
	return {
		expectedJob: { filename: 'swap.gcode', runId: 'swap-print' },
		settingsRevision: 7,
		confirmed: true
	};
}
it('runs only the selected change/resume macros, owns the session and deduplicates physical dispatch', async () => {
	const f = await fixture();
	const common = await prepareSwap(f);
	const id = crypto.randomUUID();
	const begin = { type: 'filamentChangeBegin' as const, ...common, adoptPaused: false };
	await f.submit(begin, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	const session = (await f.snapshot()).filamentChange!;
	expect(session).toMatchObject({ id, stage: 'paused', ownerId: owner.id, step: 1 });
	expect(f.operations).toEqual([{ type: 'controlScript', script: 'M600\nM400' }]);
	await f.submit(begin, owner, id);
	expect(f.operations).toHaveLength(1);
	await expect(f.submit({ type: 'resume', expectedJob: common.expectedJob })).rejects.toThrow(
		'guidance'
	);
	await expect(f.submit({ type: 'home', axes: 'all' })).rejects.toThrow('guidance');
	const resume = {
		type: 'filamentChangeResume' as const,
		sessionId: id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	};
	await f.submit(resume, { ...owner, id: 'other' });
	await f.finished();
	expect(f.operations).toHaveLength(1);
	await f.submit(resume);
	await f.finished();
	expect(f.operations).toEqual([
		{ type: 'controlScript', script: 'M600\nM400' },
		{ type: 'controlScript', script: 'RESUME\nM400' }
	]);
	expect((await f.snapshot()).filamentChange?.stage).toBe('finished');
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect((await f.snapshot()).liveRecovery).toBeNull();
});
it('adopts an existing pause without sending M600, keeps staged resume paused and rejects stale steps', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	expect(f.operations).toHaveLength(0);
	const session = (await f.snapshot()).filamentChange!;
	f.setBehavior('stagedResume');
	const resume = {
		type: 'filamentChangeResume' as const,
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	};
	await f.submit(resume);
	await f.finished();
	expect((await f.snapshot()).filamentChange).toMatchObject({
		stage: 'paused',
		step: 2,
		message: expect.stringContaining('remains paused')
	});
	await f.submit(resume);
	await f.finished();
	expect(f.operations).toHaveLength(1);
	await f.submit({
		type: 'filamentChangeEnd',
		sessionId: session.id,
		expectedStep: 2,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).filamentChange?.stage).toBe('finished');
	expect(f.operations).toHaveLength(1);
});
it('retains unknown filament outcomes without replay and permits explicit paused owner recovery', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	f.setBehavior('drop');
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: false });
	await f.finished();
	// The printer was already paused: stale begin is rejected before dispatch.
	expect(f.operations).toHaveLength(0);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	const action = await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: 1,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).filamentChange?.stage).toBe('review');
	expect(f.operations).toHaveLength(1);
	await f.runtime.runPromise(f.service.recover(action.id, owner, common.expectedJob));
	await f.submit({
		type: 'filamentChangeRecover',
		sessionId: session.id,
		expectedStep: 2,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).filamentChange).toMatchObject({ stage: 'paused', step: 3 });
	expect(f.operations).toHaveLength(1);
});
it('invalidates filament continuity after reconnect and lets an owner end guidance with stopped run identity absent', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			generation: s.generation + 1,
			job: { ...s.job, runId: undefined, state: 'standby' as const, filename: '' },
			paused: false
		}))
	);
	await expect.poll(async () => (await f.snapshot()).filamentChange?.stage).toBe('review');
	await f.submit({
		type: 'filamentChangeEnd',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: { filename: '', runId: '' },
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).filamentChange?.stage).toBe('finished');
	expect(f.operations).toHaveLength(0);
});

it('restores paused filament guidance as review after restart without executing a macro', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'perilune-swap-restart-'));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, 'state.sqlite');
	const a = await fixture(file);
	const common = await prepareSwap(a, true);
	await a.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await a.finished();
	const session = (await a.snapshot()).filamentChange!;
	await a.runtime.dispose();
	const b = await fixture(file);
	expect((await b.snapshot()).filamentChange).toMatchObject({ id: session.id, stage: 'review' });
	expect(b.operations).toHaveLength(0);
	await b.submit({
		type: 'filamentChangeEnd',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: { filename: '', runId: '' },
		confirmed: true
	});
	await b.finished();
	expect((await b.snapshot()).filamentChange?.stage).toBe('finished');
	expect(b.operations).toHaveLength(0);
});
it('retries only a failed filament interruption checkpoint after operator revocation', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	let allowed = true;
	await f.submit(
		{ type: 'filamentChangeBegin', ...common, adoptPaused: true },
		{
			...owner,
			authorized: () => {
				if (!allowed) throw new Error('Authorization storage unavailable');
				return true;
			}
		}
	);
	await f.finished();
	const sql = await f.runtime.runPromise(SqlClient);
	await f.runtime.runPromise(sql`DROP TABLE filament_change_sessions`);
	allowed = false;
	await expect.poll(async () => (await f.snapshot()).storage).toBe('degraded');
	expect((await f.snapshot()).filamentChange?.stage).toBe('review');
	await f.runtime.runPromise(
		sql`CREATE TABLE filament_change_sessions(target TEXT PRIMARY KEY,state TEXT NOT NULL)`
	);
	await expect.poll(async () => (await f.snapshot()).storage).toBe('healthy');
	const rows = await f.runtime.runPromise(
		sql<{ state: string }>`SELECT state FROM filament_change_sessions`
	);
	expect(JSON.parse(rows[0].state).stage).toBe('review');
	expect(f.operations).toHaveLength(0);
});
it('rejects changed settings, cold resume, lost pause telemetry and revoked admission without physical commands', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	await f.submit({
		type: 'filamentChangeBegin',
		...common,
		settingsRevision: 6,
		adoptPaused: true
	});
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	await f.runtime.runPromise(SubscriptionRef.update(f.state, (s) => ({ ...s, paused: null })));
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	await f.runtime.runPromise(SubscriptionRef.update(f.state, (s) => ({ ...s, paused: true })));
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			filament: { ...s.filament!, canExtrude: false },
			heaters: { ...s.heaters, nozzle: { current: 25, target: 0 } }
		}))
	);
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: 1,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).actions[0].message).toContain('cold');
	await expect(
		f.submit(
			{
				type: 'filamentChangeEnd',
				sessionId: session.id,
				expectedStep: 1,
				expectedJob: common.expectedJob,
				confirmed: true
			},
			{ ...owner, authorized: () => false }
		)
	).rejects.toThrow('authorized');
	expect(f.operations).toHaveLength(0);
});

it('lets an owner end only guidance offline while retaining unknown-action recovery and deduplicating the receipt', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	f.setBehavior('drop');
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: 1,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	const before = await f.snapshot();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			connection: 'reconnecting' as const,
			telemetryReady: false
		}))
	);
	await expect.poll(async () => (await f.snapshot()).connection).toBe('reconnecting');
	const command = {
		type: 'filamentChangeEnd' as const,
		sessionId: session.id,
		expectedStep: 2,
		expectedJob: { filename: '', runId: '' },
		confirmed: true
	};
	const id = crypto.randomUUID();
	await f.submit(command, owner, id);
	await f.submit(command, owner, id);
	const after = await f.snapshot();
	expect(after.filamentChange?.stage).toBe('finished');
	expect(after.liveRecovery).toEqual(before.liveRecovery);
	expect(after.safety).toEqual(before.safety);
	expect(after.storage).toBe(before.storage);
	expect(after.actions.filter((a) => a.id === id)).toHaveLength(1);
	expect(f.operations).toHaveLength(1);
});

it('turns changed macro configuration into review without dispatching another physical command', async () => {
	const f = await fixture();
	const common = await prepareSwap(f, true);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			filamentChange: { ...s.filamentChange!, fingerprint: 'b'.repeat(64) }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).filamentChange?.stage).toBe('review');
	const session = (await f.snapshot()).filamentChange!;
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('failed');
	expect(f.operations).toHaveLength(0);
});

async function prepareAssisted(f: Awaited<ReturnType<typeof fixture>>) {
	const common = await prepareSwap(f, true);
	const sql = await f.runtime.runPromise(SqlClient);
	const target = createHash('sha256').update('fixture').digest('hex');
	const rows = await f.runtime.runPromise(
		sql<{ value: string }>`SELECT value FROM filament_change_settings WHERE target=${target}`
	);
	const settings = {
		...JSON.parse(rows[0].value),
		mode: 'assisted',
		assisted: {
			parking: 'printer',
			parkX: 0,
			parkY: 0,
			zLift: 5,
			unload: 20,
			load: 20,
			purge: 5,
			speed: 1
		}
	};
	await f.runtime.runPromise(
		sql`UPDATE filament_change_settings SET value=${JSON.stringify(settings)} WHERE target=${target}`
	);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			gcodePosition: { x: 100, y: 100, z: 20, e: 100 },
			filamentChange: {
				...s.filamentChange!,
				assisted: {
					supported: true,
					reason: null,
					maxDistance: 50,
					maxVelocity: 5,
					customPause: true
				}
			}
		}))
	);
	return common;
}
it('assisted parking is explicit, bounded extrusion preserves state and duplicate UUIDs never repeat it', async () => {
	const f = await fixture();
	const common = await prepareAssisted(f);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	let session = (await f.snapshot()).filamentChange!;
	const step = () => ({
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.submit({ type: 'filamentChangeFeed', operation: 'unload', ...step() });
	await f.finished();
	expect(f.operations).toHaveLength(0);
	await f.submit({ type: 'filamentChangePark', ...step() });
	await f.finished();
	session = (await f.snapshot()).filamentChange!;
	expect(session.assisted?.parked).toBe(true);
	expect(f.operations).toHaveLength(0);
	const id = crypto.randomUUID(),
		command = { type: 'filamentChangeFeed' as const, operation: 'unload' as const, ...step() };
	await f.submit(command, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	expect(f.operations).toHaveLength(1);
	expect(f.operations[0]).toMatchObject({
		script: expect.stringContaining('M83\nM220 S100\nM221 S100\nG1 E-20.000 F60.000')
	});
	expect(f.operations[0]).toMatchObject({
		script: expect.stringMatching(/RESTORE_GCODE_STATE NAME=perilune_swap_[a-f0-9]+$/)
	});
	await f.submit(command, owner, id);
	expect(f.operations).toHaveLength(1);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			gcodePosition: { ...s.gcodePosition!, x: 101 }
		}))
	);
	await expect.poll(async () => (await f.snapshot()).filamentChange?.stage).toBe('review');
	expect((await f.snapshot()).filamentChange?.assisted?.parked).toBe(false);
});
it('an uncertain assisted extrusion is never retried and invalidates parking', async () => {
	const f = await fixture();
	const common = await prepareAssisted(f);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	let session = (await f.snapshot()).filamentChange!;
	await f.submit({
		type: 'filamentChangePark',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	session = (await f.snapshot()).filamentChange!;
	f.setBehavior('drop');
	const command = {
			type: 'filamentChangeFeed' as const,
			operation: 'purge' as const,
			sessionId: session.id,
			expectedStep: session.step,
			expectedJob: common.expectedJob,
			confirmed: true
		},
		id = crypto.randomUUID();
	await f.submit(command, owner, id);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).filamentChange).toMatchObject({
		stage: 'review',
		assisted: { parked: false }
	});
	await f.submit(command, owner, id);
	expect(f.operations).toHaveLength(1);
});

it('generated assisted parking lifts once before feeding and respects server opt-in', async () => {
	const f = await fixture();
	const common = await prepareAssisted(f);
	const sql = await f.runtime.runPromise(SqlClient),
		target = createHash('sha256').update('fixture').digest('hex');
	const rows = await f.runtime.runPromise(
		sql<{ value: string }>`SELECT value FROM filament_change_settings WHERE target=${target}`
	);
	const setup = JSON.parse(rows[0].value);
	setup.assisted.parking = 'perilune';
	setup.assisted.parkX = 10;
	setup.assisted.parkY = 20;
	await f.runtime.runPromise(
		sql`UPDATE filament_change_settings SET value=${JSON.stringify(setup)} WHERE target=${target}`
	);
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			filamentChange: {
				...s.filamentChange!,
				assisted: { ...s.filamentChange!.assisted!, customPause: false }
			}
		}))
	);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	let session = (await f.snapshot()).filamentChange!;
	const park = {
		type: 'filamentChangePark' as const,
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	};
	await f.submit(park);
	await f.finished();
	expect((await f.snapshot()).actions[0].status).toBe('completed');
	session = (await f.snapshot()).filamentChange!;
	expect(session.assisted).toMatchObject({ parked: true, position: { x: 10, y: 20, z: 25 } });
	await f.submit({ ...park, expectedStep: session.step });
	await f.finished();
	expect(f.operations).toHaveLength(1);
	const disabled = await fixture(':memory:', false),
		disabledCommon = await prepareAssisted(disabled);
	await disabled.submit({ type: 'filamentChangeBegin', ...disabledCommon, adoptPaused: true });
	await disabled.finished();
	const disabledSession = (await disabled.snapshot()).filamentChange!;
	await expect(
		disabled.submit({ ...park, sessionId: disabledSession.id, expectedStep: disabledSession.step })
	).rejects.toThrow('disabled');
});

it('a reconciled unaccepted ID cannot later dispatch a live print command', async () => {
	const f = await fixture();
	const id = crypto.randomUUID();
	await f.runtime.runPromise(
		SubscriptionRef.update(f.state, (s) => ({
			...s,
			job: { ...s.job, state: 'printing' as const, filename: 'fixture.gcode', runId: 'fixture-run' }
		}))
	);
	expect((await f.runtime.runPromise(reconcilePrinterSubmission(id, owner.id)))?.status).toBe(
		'failed'
	);
	await expect(
		f.submit(
			{ type: 'pause', expectedJob: { filename: 'fixture.gcode', runId: 'fixture-run' } },
			owner,
			id
		)
	).rejects.toThrow(/another command/);
	expect(f.operations).toHaveLength(0);
});

async function prepareSlicerSwap(f: Awaited<ReturnType<typeof fixture>>) {
	const common = await prepareSwap(f, true);
	const sql = await f.runtime.runPromise(SqlClient);
	await f.runtime.runPromise(
		sql`UPDATE filament_change_settings SET value=json_set(value,'$.mode','slicer')`
	);
	return common;
}
it('slicer guidance adopts without commands and resumes once without parking or feeding', async () => {
	const f = await fixture();
	const common = await prepareSlicerSwap(f);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: false });
	await f.finished();
	expect(f.operations).toHaveLength(0);
	expect((await f.snapshot()).filamentChange).toBeFalsy();
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	expect(session.slicerManaged).toBe(true);
	expect(f.operations).toHaveLength(0);
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect(f.operations).toEqual([{ type: 'controlScript', script: 'RESUME\nM400' }]);
	expect((await f.snapshot()).filamentChange?.stage).toBe('finished');
});
it('a staged Resume is a contract failure in slicer mode, never a request to press Resume again', async () => {
	const f = await fixture();
	const common = await prepareSlicerSwap(f);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	f.setBehavior('stagedResume');
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect(f.operations).toEqual([{ type: 'controlScript', script: 'RESUME\nM400' }]);
	expect((await f.snapshot()).filamentChange?.stage).toBe('review');
	expect((await f.snapshot()).actions[0].status).toBe('unknown');
	expect((await f.snapshot()).actions[0].message).toContain(
		'Resume command left this print paused'
	);
	expect((await f.snapshot()).filamentChange?.message).toContain(
		'Resume command left this print paused'
	);
});
it('waits through a stale paused observation after a single slicer Resume', async () => {
	const f = await fixture();
	const common = await prepareSlicerSwap(f);
	await f.submit({ type: 'filamentChangeBegin', ...common, adoptPaused: true });
	await f.finished();
	const session = (await f.snapshot()).filamentChange!;
	f.setBehavior('stagedResume');
	let observations = 0;
	f.setRefresh(async () => {
		if (f.operations.length && ++observations === 2)
			await f.runtime.runPromise(
				SubscriptionRef.update(f.state, (s) => ({
					...s,
					paused: false,
					job: { ...s.job, state: 'printing' as const }
				}))
			);
	});
	await f.submit({
		type: 'filamentChangeResume',
		sessionId: session.id,
		expectedStep: session.step,
		expectedJob: common.expectedJob,
		confirmed: true
	});
	await f.finished();
	expect(f.operations).toHaveLength(1);
	expect((await f.snapshot()).filamentChange?.stage).toBe('finished');
});
