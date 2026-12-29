import { mailConfig } from './mail-config.js';
import { claimProcess } from './process-lock.mjs';
import { building, dev } from '$app/env';
import { error } from '@sveltejs/kit';
import { createAuthService } from './service.js';

// During component tests Kit imports remote modules to discover their exports.
// The dev server can run with NODE_ENV=production. Keep metadata discovery
// away from the installation in either environment.
const metadataOnly = building || (dev && process.env.VITEST === 'true');
const configured = process.env.PERILUNE_ORIGIN;
if (!metadataOnly && process.env.NODE_ENV === 'production' && !configured)
	throw new Error('Set PERILUNE_ORIGIN before starting Perilune.');
export const installationOrigin = configured ?? 'http://localhost:4181';
const origin = installationOrigin;
const url = new URL(origin);
if (
	url.origin !== origin ||
	!['http:', 'https:'].includes(url.protocol) ||
	(url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
)
	throw new Error('PERILUNE_ORIGIN must be an HTTPS origin (HTTP is supported on loopback).');
export const authService = metadataOnly
	? undefined
	: createAuthService(
			process.env.PERILUNE_DATABASE ?? './data/perilune.sqlite',
			origin,
			process.env.PERILUNE_AUTH_SECRET,
			undefined,
			Boolean(mailConfig())
		);
if (authService) claimProcess(authService.db, true);
export function sameOrigin(request: Request) {
	if (request.headers.get('origin') !== origin) error(403, 'Request origin is not allowed.');
}

export const mailEnabled = authService?.mailEnabled ?? false;
