import { spawn } from 'node:child_process';
import { tasks } from './tasks.mjs';

// Each group runs serially; CI gives groups separate runners and isolated ports/data.
const groups = {
	platform: [
		'test:smoke',
		'test:smoke:live',
		'test:smoke:camera',
		'test:smoke:auth',
		'test:smoke:account-email',
		'test:smoke:readiness'
	],
	calibration: ['test:smoke:calibration', 'test:smoke:mesh-probe', 'test:smoke:live-mesh'],
	workspaces: ['test:smoke:jobs'],
	actions: ['test:smoke:console', 'test:smoke:progressive', 'test:smoke:live-actions']
};
const listed = Object.values(groups).flat();
const routine = ['test:smoke', 'test:smoke:readiness'];
const expected = Object.keys(tasks).filter((name) => /^test:smoke(?::|$)/.test(name));
if (
	new Set(routine).size !== routine.length ||
	routine.some((name) => !listed.includes(name)) ||
	new Set(listed).size !== listed.length ||
	listed.length !== expected.length ||
	expected.some((name) => !listed.includes(name)) ||
	listed.some((name) => !/^node scripts\/smoke[\w-]*\.mjs$/.test(tasks[name] ?? ''))
)
	throw new Error('Every production smoke script must belong to exactly one CI group.');
const selected = process.argv[2] ?? 'all';
if (selected === '--check') {
	console.log(
		`Smoke inventory: ${listed.length} suites in ${Object.keys(groups).length} groups, ${routine.length} in routine validation.`
	);
} else {
	if (selected !== 'all' && selected !== 'routine' && !Object.hasOwn(groups, selected))
		throw new Error(`Unknown smoke group: ${selected}`);
	const selectedTasks =
		selected === 'routine' ? routine : selected === 'all' ? listed : groups[selected];
	for (const name of selectedTasks) {
		console.log(`\nRunning ${name}`);
		const status = await new Promise((resolve, reject) => {
			const child = spawn(process.execPath, [tasks[name].slice('node '.length)], {
				stdio: 'inherit'
			});
			child.once('error', reject);
			child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
		});
		if (status !== 0) {
			process.exitCode = status;
			break;
		}
	}
}
