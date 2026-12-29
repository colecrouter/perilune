import type { ApplicationPhase, ConfigRecovery } from '#lib/domain/config-application.js';

// Shared by the operator journey, isolated stories and component tests. Keep the
// diagnostic long enough to exercise wrapping even when it contains no spaces.
export const previousSource =
	'# fixture-private-config\n[printer]\nmax_velocity: 200\n[extruder]\nrotation_distance: 7.5 # keep\ngear_ratio: 50:10\n';
export const repairedSource = previousSource + '# Independent edit during restart\n';
export const invalidSource = previousSource.replace('[printer]\n', '[printer]\nbad: 1\n');
export const appliedSource = previousSource.replace('max_velocity: 200', 'max_velocity: 180');
export const startupDiagnostic = `Option 'bad' is not valid in section 'printer'

Once the underlying issue is corrected, use the "RESTART" command to reload
the config and restart the host software.
Printer is halted

Included configuration:
profiles/${'orbital_bracket_'.repeat(10)}.cfg`;

const messages: Record<ApplicationPhase, string> = {
	queued: 'Reviewed operation admitted. Snapshot stored before any printer write.',
	writing:
		'Snapshot stored. Uploading the reviewed file; an acknowledgement loss will not trigger a retry.',
	restarting: 'File bytes verified. Requesting Klipper restart and waiting for a fresh startup.',
	reviewed: 'An owner reviewed the external repair. The original restart remains unverified.',
	ready: 'Reviewed file saved and fresh Klipper startup verified.',
	error:
		'File saved, but Klipper reported an error. Review the diagnostic or restore the previous file.',
	unknown:
		'Perilune restarted during this operation. No upload or restart was replayed. Check the saved bytes and printer state before recovery.'
};

export function recoveryScenario(phase: ApplicationPhase): ConfigRecovery {
	return {
		enabled: true,
		application: {
			id: '1668cd6e-c7f4-4d36-b999-24466b245784',
			path: 'printer.cfg',
			mode: 'apply',
			phase,
			message: messages[phase],
			diagnostic: phase === 'error' ? startupDiagnostic : null,
			createdAt: Date.parse('2026-04-03T14:10:00Z'),
			updatedAt: Date.parse('2026-04-03T14:10:08Z'),
			writeVerified: ['restarting', 'ready', 'error'].includes(phase),
			revertOf: null
		}
	};
}
