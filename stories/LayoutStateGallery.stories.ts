import type { Meta, StoryObj } from '@storybook/svelte-vite';
import LayoutStateGallery from '#lib/components/LayoutStateGallery.svelte';

const meta = {
	title: 'Components/Layout State Gallery',
	component: LayoutStateGallery
} satisfies Meta<typeof LayoutStateGallery>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
