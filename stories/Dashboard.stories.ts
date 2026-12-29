import type { Meta, StoryObj } from '@storybook/svelte-vite';
import Dashboard from './Dashboard.svelte';
import { getChannel } from 'storybook/preview-api';
import { within } from 'storybook/test';
import { showDashboard } from '../.storybook/transport.js';
import type { DashboardScenario } from './fixtures/dashboard.js';

const meta = { title: 'Dashboard', component: Dashboard } satisfies Meta<typeof Dashboard>;
export default meta;
const scenario = (state: DashboardScenario): StoryObj<typeof meta> => ({
	beforeEach: () => showDashboard(state)
});

export const Idle = scenario('idle');
export const Printing = scenario('printing');
export const WithCamera = scenario('camera');
export const Paused = scenario('paused');
export const StopReview = {
	...scenario('paused'),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole('button', { name: 'Stop print' }));
		// The review is portalled outside the story root.
		const dialog = await within(document.body).findByRole('dialog', { name: 'Stop this print?' });
		await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Cool down bed' }));
	}
} satisfies StoryObj<typeof meta>;
export const Blocked = scenario('blocked');
export const Reconnecting = scenario('reconnecting');
export const StartupFailure = {
	...scenario('startupFailure'),
	play: async ({ canvas }) => {
		// Keep the recovery entry point usable in both the manager and a direct canvas URL.
		const entry = await canvas.findByRole('link', { name: /Open configuration recovery/ });
		entry.addEventListener('click', (event) => {
			event.preventDefault();
			const storyId = 'configuration-recovery--startup-failure';
			const channel = getChannel();
			if (window.parent === window || !channel) location.search = `?id=${storyId}&viewMode=story`;
			else channel.emit('selectStory', { storyId });
		});
	}
} satisfies StoryObj<typeof meta>;
