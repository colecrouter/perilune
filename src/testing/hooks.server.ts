import type { Handle } from '@sveltejs/kit/hooks';

// Component fixtures own their transports. Block unmatched requests before
// Kit can start the installation or load a route.
export const handle: Handle = () =>
	new Response('No component fixture for this request.', { status: 404 });
