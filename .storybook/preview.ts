import type { Preview } from '@storybook/svelte-vite';
import '../src/lib/styles.css';

export default {
	parameters: {
		layout: 'fullscreen',
		viewport: {
			options: {
				narrow: { name: 'Small phone', styles: { width: '320px', height: '740px' } },
				phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
				tablet: { name: 'Tablet', styles: { width: '768px', height: '1024px' } },
				desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' } }
			}
		}
	}
} satisfies Preview;
