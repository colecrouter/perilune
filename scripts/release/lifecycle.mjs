/** Destructive only to uniquely named disposable Docker volumes/containers. No printer connection. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium, request } from 'playwright';
import { version } from './version.mjs';
const [previousImage, image] = process.argv.slice(2);
if (!previousImage || !image) throw Error('Usage: lifecycle.mjs PREVIOUS_IMAGE CANDIDATE_IMAGE');
const prefix = `perilune-release-${process.pid}`;
const volumes = [
	prefix + '-data',
	prefix + '-backup',
	prefix + '-restore',
	prefix + '-candidate-backup',
	prefix + '-fresh-data',
	prefix + '-fresh-backup'
];
const container = prefix + '-app';
const docker = (...args) =>
	execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 }).trim();
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`;
const context = await request.newContext({ baseURL: base, extraHTTPHeaders: { Origin: base } });
const wait = async () => {
	for (let i = 0; i < 100; i++) {
		try {
			const r = await context.get('/health');
			if (r.ok()) return r.json();
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	throw Error('Container startup failed');
};
const start = async (selected, volume, backup = volumes[1]) => {
	docker(
		'run',
		'-d',
		'--name',
		container,
		'-p',
		`127.0.0.1:${port}:3000`,
		'-e',
		`PERILUNE_ORIGIN=${base}`,
		'-e',
		'PERILUNE_MOONRAKER_URL=',
		'-e',
		'PERILUNE_CAMERA_COMPANION_URL=',
		'-v',
		`${volume}:/app/data`,
		'-v',
		`${backup}:/app/backups`,
		selected
	);
	return wait();
};
const stop = () => docker('rm', '-f', container);
const sql = (statement) =>
	docker(
		'exec',
		container,
		'node',
		'--input-type=module',
		'-e',
		`import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.env.PERILUNE_DATABASE);console.log(JSON.stringify(db.prepare(${JSON.stringify(statement)}).all()));db.close();`
	);
// Each image supplies its own Kit client. Exercise a fresh browser session after
// every install, upgrade and restore without inspecting a compiled remote ID.
const browser = await chromium.launch({ headless: true });
const signIn = async ({ enroll = false } = {}) => {
	const page = await browser.newPage({ baseURL: base, serviceWorkers: 'block' });
	const email = 'release@example.test';
	const password = 'release-fixture-password';
	try {
		if (enroll) {
			const token = docker('exec', container, 'node', 'scripts/auth.mjs', 'setup')
				.split('\n')
				.at(-1);
			await page.goto('/setup');
			await page.getByLabel('Setup token').fill(token);
			await page.getByLabel('Your name').fill('Release fixture');
			await page.getByLabel('Email', { exact: true }).fill(email);
			await page.getByLabel('Password', { exact: true }).fill(password);
			await page.getByRole('button', { name: 'Create account' }).click();
		} else {
			await page.goto('/login');
		}
		await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
		await page.getByLabel('Email', { exact: true }).fill(email);
		await page.getByLabel('Password', { exact: true }).fill(password);
		await page.getByRole('button', { name: 'Sign in', exact: true }).click();
		await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
	} finally {
		await page.close();
	}
};
const fixtureSnapshot = () => ({
	preferences: JSON.parse(sql('SELECT owner,value FROM user_preferences ORDER BY owner')),
	filament: JSON.parse(
		sql('SELECT target,revision,value FROM filament_change_settings ORDER BY target')
	),
	pushKeys: JSON.parse(sql('SELECT public_key,private_key FROM push_keys WHERE id=1')),
	receipts: JSON.parse(
		sql(
			"SELECT id,payload,status,actor_id,message,created_at FROM actions WHERE id LIKE 'release-fixture-%' ORDER BY id"
		)
	)
});
try {
	for (const volume of volumes) docker('volume', 'create', volume);
	// Bootstrap images predate the owned backup directory; prepare only this disposable volume.
	docker(
		'run',
		'--rm',
		'--user',
		'0',
		'-v',
		`${volumes[1]}:/app/backups`,
		'--entrypoint',
		'node',
		previousImage,
		'-e',
		"require('node:fs').chownSync('/app/backups',1000,1000)"
	);
	// Verify owner enrollment and backup on a fresh candidate, independently of upgrade.
	await start(image, volumes[4], volumes[5]);
	await signIn({ enroll: true });
	docker('exec', container, 'node', 'scripts/backup.mjs', '/app/backups/fresh-install');
	stop();
	await start(previousImage, volumes[0]);
	await signIn({ enroll: true });

	sql('CREATE TABLE release_acceptance(value TEXT)');
	sql("INSERT INTO release_acceptance VALUES ('before-upgrade')");
	const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
	const owner = JSON.parse(sql(`SELECT id FROM "user" WHERE email='release@example.test'`))[0].id;
	const preferences = JSON.stringify({
		serif: false,
		jobsPageSize: 25,
		futureBetaFixture: 'preserved'
	});
	const filament = JSON.stringify({
		revision: 2,
		fingerprint: '',
		mode: 'disabled',
		changeMacro: 'M600',
		resumeMacro: 'RESUME',
		reviewed: false
	});
	sql(`INSERT INTO user_preferences(owner,value) VALUES(${quote(owner)},${quote(preferences)})`);
	sql(
		`INSERT INTO filament_change_settings(target,revision,value) VALUES('release-fixture',7,${quote(filament)})`
	);
	for (const status of ['completed', 'unknown']) {
		sql(
			`INSERT INTO actions(id,payload,label,status,created_at,message,actor_id) VALUES('release-fixture-${status}','{"type":"pause"}','Synthetic release receipt','${status}',1,'Synthetic receipt; never replay',${quote(owner)})`
		);
	}
	const before = fixtureSnapshot();
	docker('exec', container, 'node', 'scripts/backup.mjs', '/app/backups/pre-upgrade');
	stop();
	const health = await start(image, volumes[0], volumes[3]);
	docker('exec', container, 'node', 'scripts/backup.mjs', '/app/backups/candidate-fresh-volume');
	assert.equal(health.status, 'ok');
	assert.equal(health.version, version, 'Candidate reports the declared release version');
	assert.match(health.revision, /^[a-f0-9]{40}$/, 'Candidate reports a full source commit');
	assert.equal(
		health.revision,
		docker(
			'image',
			'inspect',
			image,
			'--format',
			'{{index .Config.Labels "org.opencontainers.image.revision"}}'
		)
	);
	await signIn();
	assert.deepEqual(JSON.parse(sql('SELECT value FROM release_acceptance')), [
		{ value: 'before-upgrade' }
	]);
	assert.deepEqual(
		fixtureSnapshot(),
		before,
		'Application settings, push identity and completed/unknown receipts survive upgrade with statuses unchanged'
	);
	sql("UPDATE release_acceptance SET value='after-upgrade'");
	sql("UPDATE user_preferences SET value='{}'");
	stop();
	// Restore into a fresh volume; never launch old code against the migrated volume.
	docker(
		'run',
		'--rm',
		'-v',
		`${volumes[1]}:/backup:ro`,
		'-v',
		`${volumes[2]}:/app/data`,
		'--entrypoint',
		'node',
		image,
		'scripts/restore.mjs',
		'/backup/pre-upgrade',
		'--server-stopped'
	);
	await start(previousImage, volumes[2]);
	await signIn();
	assert.deepEqual(JSON.parse(sql('SELECT value FROM release_acceptance')), [
		{ value: 'before-upgrade' }
	]);
	assert.deepEqual(
		fixtureSnapshot(),
		before,
		'Matching backup restores original settings, push identity and receipts'
	);
	assert.equal(JSON.parse(sql('PRAGMA quick_check'))[0].quick_check, 'ok');
	console.log(
		JSON.stringify({
			install: true,
			freshCandidateEnrollment: true,
			freshCandidateBackup: true,
			applicationSettingsRetained: true,
			pushIdentityRetained: true,
			unknownReceiptsRetained: true,
			upgrade: true,
			rollback: true,
			accountsRetained: true,
			matchingSecretRestored: true,
			previousImage,
			image
		})
	);
} catch (cause) {
	try {
		console.error(docker('logs', container));
	} catch {}
	throw cause;
} finally {
	try {
		stop();
	} catch {}
	for (const volume of volumes) {
		try {
			docker('volume', 'rm', volume);
		} catch {}
	}
	await Promise.all([context.dispose(), browser.close()]);
}
