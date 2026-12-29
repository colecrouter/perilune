import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vite-plus/test';
import { createAuthService, digest } from './service.js';

export const origin = 'http://localhost:4181';
export const password = 'fixture-account-password';
export function fixture(verifier?: (data: { hash: string; password: string }) => Promise<boolean>) {
	const directory = mkdtempSync(join(tmpdir(), 'perilune-auth-'));
	const service = createAuthService(join(directory, 'auth.sqlite'), origin, undefined, verifier);
	const setup = (token = 'setup-fixture') =>
		service.db
			.prepare('INSERT INTO enrollment VALUES (?,?,?,?,NULL,?)')
			.run(digest(token), 'owner', 'setup', Date.now() + 60000, Date.now());
	const close = () => {
		service.close();
		rmSync(directory, { recursive: true, force: true });
	};
	return { service, setup, close, filename: join(directory, 'auth.sqlite') };
}
let loginClient = 1;
export async function login(service: ReturnType<typeof createAuthService>, email: string) {
	const response = await service.auth.handler(
		new Request(`${origin}/api/auth/sign-in/email`, {
			method: 'POST',
			headers: {
				Origin: origin,
				'Content-Type': 'application/json',
				'x-perilune-client-ip': `192.0.2.${loginClient++}`
			},
			body: JSON.stringify({ email, password })
		})
	);
	expect(response.status).toBe(200);
	const headers = new Headers({
		cookie: response.headers
			.getSetCookie()
			.map((cookie) => cookie.split(';')[0])
			.join('; ')
	});
	const identity = await service.identity(headers);
	expect(identity).toBeTruthy();
	return identity!;
}
