import { error, json, type RequestEvent } from '@sveltejs/kit';
import { Effect } from 'effect';
import { sameOrigin } from './auth/index.js';
import { duringSession } from './job-operation.js';
import { Uploads } from './capabilities.js';
import { SlicerAccess, discoveryRequest } from './slicer-http.js';
import { Operator, Slicer } from './scopes.js';

async function parseUpload(event: RequestEvent, bytes: Uint8Array, canPrint: boolean) {
	const contentType = event.request.headers.get('content-type') ?? '';
	if (!contentType.startsWith('multipart/form-data'))
		return { name: event.url.searchParams.get('name') ?? '', content: bytes, start: false };
	let form: FormData;
	try {
		form = await new Response(bytes as BodyInit, {
			headers: { 'Content-Type': contentType }
		}).formData();
	} catch {
		error(400, 'Invalid file upload.');
	}
	let start = false;
	for (const field of ['print', 'start_print']) {
		const value = form.get(field) ?? 'false';
		if (!['', 'false', '0', 'true', '1'].includes(value as string))
			error(400, 'Invalid print flag.');
		start ||= value === 'true' || value === '1';
	}
	if (start && !canPrint) error(403, 'An upload-and-print slicer key is required.');
	if (form.get('path') || (form.get('root') && form.get('root') !== 'gcodes'))
		error(400, 'Upload to the G-code library without a subfolder.');
	const file = form.get('file');
	if (!(file instanceof File)) error(400, 'Choose one G-code file.');
	if (form.getAll('file').length !== 1) error(400, 'Upload one file at a time.');
	return { name: file.name, content: new Uint8Array(await file.arrayBuffer()), start };
}

function upload(
	event: RequestEvent,
	compatible: boolean,
	start?: SlicerAccess['Service']['start']
) {
	return Effect.gen(function* () {
		const service = yield* Uploads;
		const signal = event.request.signal;
		yield* Effect.acquireRelease(
			service.beginUpload.pipe(
				Effect.match({
					onFailure: (cause) => error(409, cause.message),
					onSuccess: (finish) => finish
				})
			),
			(finish) => Effect.sync(finish)
		);
		if (process.env.PERILUNE_MOONRAKER_URL?.trim() && process.env.PERILUNE_LIVE_CONTROLS !== 'true')
			error(409, 'Live files are read-only on this server.');
		if (!(yield* service.available)) error(503, 'File library is unavailable.');
		const bytes = yield* service.readBody(event.request, signal);
		const parsed = yield* Effect.promise(() => parseUpload(event, bytes, Boolean(start)));
		const file = yield* service.upload(parsed.name, parsed.content);
		if (parsed.start && start) {
			const receipt = yield* start(file.name);
			if (receipt instanceof Response) return receipt;
		}
		const result = {
			item: { path: file.name, root: 'gcodes', size: file.size, modified: file.modified / 1000 },
			print_started: parsed.start,
			print_queued: false,
			action: 'create_file'
		};
		// Older Orca versions read result.item.path. Newer clients read item.path.
		return compatible ? json({ ...result, result }) : json({ file });
	}).pipe(
		Effect.scoped,
		Effect.match({
			onFailure: (cause) => error(400, cause.message),
			onSuccess: (response) => response
		})
	);
}

const browserUpload = Operator.handler(function* (event: RequestEvent, compatible: boolean) {
	sameOrigin(event.request);
	return yield* duringSession(upload(event, compatible));
});
const slicerUpload = Slicer.handler(function* (event: RequestEvent) {
	const key = yield* SlicerAccess;
	return yield* upload(event, true, key.start);
});

export const jobUpload = (event: RequestEvent, compatible = false) =>
	compatible && discoveryRequest(event) ? slicerUpload(event) : browserUpload(event, compatible);
