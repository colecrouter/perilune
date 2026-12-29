import type { Meta, StoryObj } from '@storybook/svelte-vite';
import Configuration from './Configuration.svelte';
import { showRecovery, type RecoveryScenario } from '../.storybook/transport.js';

const meta = {
	title: 'Configuration/Recovery',
	component: Configuration
} satisfies Meta<typeof Configuration>;
export default meta;

const scenario = (state: RecoveryScenario): StoryObj<typeof meta> => ({
	beforeEach: () => showRecovery(state)
});

export const StartupFailure = scenario('error');
export const StartupInEditor = {
	...scenario('error'),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole('button', { name: 'Raw source' }));
		const report = await canvas.findByRole('link', { name: 'Review startup error' });
		report.scrollIntoView({ block: 'center' });
	}
} satisfies StoryObj<typeof meta>;
export const LongDiagnostic = {
	...scenario('error'),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByText('Full Klipper diagnostic'));
	}
} satisfies StoryObj<typeof meta>;
export const Restarting = scenario('restarting');
export const ExternalRepair = scenario('external');
export const UnknownOutcome = scenario('unknown');
export const Unavailable = scenario('unavailable');
export const Restored = {
	...scenario('restored'),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByText('Saved files & recovery'));
	}
} satisfies StoryObj<typeof meta>;
export const Applied = scenario('ready');
