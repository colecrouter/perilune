// Test-only Kit wire adapter for transport and authorization checks. Browser
// journeys exercise Kit's own client and never need to know a remote ID.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const kit = require.resolve('@sveltejs/kit/package.json');
// Use the installed Kit compiler's resolver. No chunk scanning or application probes.
const { hash } = await import(new URL('./src/utils/hash.js', pathToFileURL(kit)));
const { stringify, parse } = await import(
	pathToFileURL(require.resolve('devalue', { paths: [kit] })).href
);
export { parse as parseDevalue };
export const remoteResult = (value, request) => {
	const url = new URL(request.url());
	const id = url.pathname.split('/_app/remote/')[1];
	const key = id + '/' + (url.searchParams.get('payload') ?? '');
	return { type: 'result', data: stringify({ _: value, q: { [key]: { v: value } } }) };
};
export const remoteArgument = (request) =>
	parse(Buffer.from(request.postDataJSON().payload, 'base64url').toString('utf8'));
export function decodeRemote(data) {
	return parse(data)._;
}
const files = {
	actions: 'src/routes/actions/actions.remote.ts',
	safety: 'src/routes/safety/safety.remote.ts',
	printer: 'src/routes/printer.remote.ts',
	console: 'src/routes/console.remote.ts',
	account: 'src/routes/account/account.remote.ts',
	jobs: 'src/routes/jobs/jobs.remote.ts',
	integrations: 'src/routes/account/integrations.remote.ts',
	access: 'src/routes/access.remote.ts',
	pairing: 'src/routes/pairing.remote.ts',
	device: 'src/routes/device.remote.ts',
	configuration: 'src/routes/configuration/configuration.remote.ts',
	camera: 'src/routes/camera/camera.remote.ts',
	reference: 'src/routes/configuration/reference.remote.ts'
};
export function remoteEndpoint(module, name) {
	if (!Object.hasOwn(files, module)) throw Error('Unknown remote module: ' + module);
	return '/_app/remote/' + hash(files[module]) + '/' + name;
}
/** Build the document request a browser sends when JavaScript is unavailable. */
export function nativeForm(module, name, fields) {
	const id = remoteEndpoint(module, name).slice('/_app/remote/'.length);
	return {
		path: '/?/remote=' + id,
		form: Object.fromEntries(Object.entries(fields).map(([key, value]) => [`${key}/${id}`, value]))
	};
}
/** Decode Kit's enhanced form body: a seven-byte header, then its serialized fields. */
export const formFields = (request) => {
	const body = request.postDataBuffer();
	return parse(body.subarray(7, 7 + body.readUInt32LE(1)).toString('utf8'))[0];
};
/** Read the first server-sent value of a live query, then close the subscription. */
export async function liveSnapshot(request, base, name) {
	const { cookies } = await request.storageState();
	const controller = new AbortController();
	const response = await fetch(base + remoteEndpoint('printer', name), {
		headers: { Cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ') },
		signal: controller.signal
	});
	if (!response.ok) throw Error(`${name} returned HTTP ${response.status}`);
	let text = '';
	const decoder = new TextDecoder();
	try {
		for await (const chunk of response.body) {
			text += decoder.decode(chunk, { stream: true });
			const event = /^data: (.+)\n\n/m.exec(text);
			if (!event) continue;
			const wire = JSON.parse(event[1]);
			if (wire.type !== 'result') throw Error(`Unexpected live response from ${name}`);
			return parse(wire.result);
		}
	} finally {
		controller.abort();
	}
	throw Error(`${name} closed before its first value`);
}
export const remoteQuery = (request, base, module, name, arg) =>
	send(request, base, module, name, arg, 'GET');
export const remoteCommand = (request, base, module, name, arg, options) =>
	send(request, base, module, name, arg, 'POST', options);

async function send(request, base, module, name, arg, method, options = {}) {
	const payload = arg === undefined ? '' : Buffer.from(stringify(arg)).toString('base64url');
	const path = remoteEndpoint(module, name);
	const response = await request.fetch(base + path, {
		method,
		headers: { 'x-sveltekit-pathname': '/account', Origin: base, ...options.headers },
		...(method === 'GET' ? { params: { payload } } : { data: { payload, refreshes: [] } })
	});
	const headers = response.headers();
	// The request hook can reject a call before Kit serializes a remote result.
	if (!response.ok()) return { status: response.status(), headers, value: await response.text() };
	const wire = await response.json();
	if (wire.type === 'error') return { status: wire.error.status, headers, value: wire.error };
	if (wire.type !== 'result') throw Error('Unexpected remote response from ' + name);
	return { status: response.status(), headers, value: decodeRemote(wire.data) };
}
