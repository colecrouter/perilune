import { error } from '@sveltejs/kit';
/** Tiny finite form reads must never wait for upload/camera transfer permits. */
export async function readBoundedBody(request: Request, limit = 8192): Promise<Uint8Array> {
	if (!request.body) error(400, 'Missing request body.');
	const reader = request.body.getReader();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		void reader.cancel('Request body timed out.').catch(() => {});
	}, 5000);
	const aborted = () => {
		void reader.cancel('Request aborted.').catch(() => {});
	};
	request.signal.addEventListener('abort', aborted, { once: true });
	if (request.signal.aborted) aborted();
	const chunks: Uint8Array[] = [];
	let size = 0,
		finished = false;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				finished = true;
				break;
			}
			size += value.length;
			if (size > limit) error(413, 'Request body is too large.');
			chunks.push(value);
		}
		if (timedOut) error(408, 'Request body timed out.');
		if (request.signal.aborted) error(400, 'Request aborted.');
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		return bytes;
	} finally {
		clearTimeout(timer);
		request.signal.removeEventListener('abort', aborted);
		if (!finished) await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

/** Kit reads plain remote form posts itself. Bound them first, as the hook does for its own calls. */
export async function boundedForm(request: Request): Promise<Request> {
	if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
		error(415, 'Use an encoded action form.');
	const bytes = await readBoundedBody(request);
	const names = [...new URLSearchParams(new TextDecoder().decode(bytes)).keys()];
	if (new Set(names).size !== names.length)
		error(400, 'Check the action fields. No action was submitted.');
	return withBody(request, bytes);
}

export const withBody = (request: Request, body: Uint8Array) =>
	new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: new Uint8Array(body),
		signal: request.signal
	});
