import type { ConfigApplication } from '#lib/domain/config-application.js';

export function snapshotExport(record: ConfigApplication, side: 'before' | 'after') {
	if (record.mode !== 'revert')
		return {
			label: side === 'before' ? 'Export previous file' : 'Export reviewed file',
			filename: `configuration-${side}.cfg`
		};
	if (side === 'before')
		return { label: 'Export pre-restore file', filename: 'configuration-pre-restore.cfg' };
	return record.phase === 'ready' && record.writeVerified
		? { label: 'Export restored file', filename: 'configuration-restored.cfg' }
		: { label: 'Export restore target', filename: 'configuration-restore-target.cfg' };
}
