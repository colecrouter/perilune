import { expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { render } from 'vitest-browser-svelte';
import TemperatureHistory from './TemperatureHistory.svelte';
const sensors = [
	{ id: 'extruder', label: 'Nozzle', current: 210, target: 215, heater: true },
	{ id: 'temperature_sensor host', label: 'Host', current: 50, target: null, heater: false }
];
const now = Date.now();
const samples = Array.from({ length: 4 }, (_, i) => ({
	at: now - (3 - i) * 5000,
	readings: {
		extruder: { current: i === 2 ? null : 200 + i, target: i === 2 ? null : 215 },
		'temperature_sensor host': { current: 50 + i, target: null }
	}
}));
test('LayerChart renders actual/target lines and keyboard-accessible sample inspection', async () => {
	const screen = await render(TemperatureHistory, { samples, sensors });
	await expect.element(screen.getByRole('slider')).toBeVisible();
	await expect.element(screen.getByText('Actual 203.0°C', { exact: true })).toBeVisible();
	await expect
		.poll(
			() =>
				document
					.querySelector('.temperature-chart path[stroke="var(--accent)"]')
					?.getAttribute('d')
					?.match(/M/g)?.length
		)
		.toBe(2);
	expect(document.querySelector('.temperature-chart path[stroke-dasharray="5 4"]')).not.toBeNull();

	await screen
		.getByRole('combobox', { name: 'Sensor', exact: true })
		.selectOptions('temperature_sensor host');
	await expect.element(screen.getByRole('slider')).toHaveAccessibleName(/Host temperatures/);
	await expect.element(screen.getByText('Actual 53.0°C', { exact: true })).toBeVisible();
});
test('history remains visible during disconnect and missing samples are unavailable', async () => {
	const screen = await render(TemperatureHistory, {
		samples: samples.slice(0, 3),
		sensors,
		connected: false
	});
	await expect.element(screen.getByText('Disconnected · history retained')).toBeVisible();
	await expect.element(screen.getByText('Actual Unavailable', { exact: true })).toBeVisible();
	await expect.element(screen.getByRole('slider')).toBeVisible();
});

test('no-sensor startup has a useful empty state', async () => {
	const screen = await render(TemperatureHistory, { samples: [], sensors: [] });
	await expect.element(screen.getByText('Waiting for temperature sensors…')).toBeVisible();
});

test('inspection selects a point on the plot with a marker and supports keyboard navigation', async () => {
	const screen = await render(TemperatureHistory, { samples, sensors });
	const plot = screen.getByRole('slider');
	await plot.click();
	expect(document.querySelector('.inspection-marker')).not.toBeNull();
	await expect.element(screen.getByText('Actual 201.0°C', { exact: true })).toBeVisible();
	await userEvent.keyboard('{End}');
	await expect.element(screen.getByText('Actual 203.0°C', { exact: true })).toBeVisible();
	await expect
		.element(screen.getByRole('button', { name: 'Return to latest', exact: true }))
		.toBeVisible();
	await screen.getByRole('button', { name: 'Return to latest', exact: true }).click();
	expect(document.querySelector('.inspection-marker')).toBeNull();
});

test('combined history keeps live and inspected readings separate without moving the plot', async () => {
	const screen = await render(TemperatureHistory, {
		samples,
		sensors,
		combined: true,
		standalone: true
	});
	const all = screen.getByRole('button', { name: 'All sensors', exact: true });
	const plot = screen.getByRole('slider', { name: /All sensor temperatures/ });
	const latest = screen.getByRole('button', { name: 'Return to latest', exact: true });
	const sampledNozzle = screen.getByText('Nozzle 203.0°C / 215.0°C target', { exact: true });
	const liveNozzle = screen.getByRole('button', {
		name: 'Focus Nozzle history. Actual 210.0°C. Target 215.0°C.'
	});

	await expect.element(all).toHaveAttribute('aria-pressed', 'true');
	await expect.element(plot).toBeVisible();
	await expect.element(liveNozzle).toBeVisible();
	await expect.element(sampledNozzle).not.toBeVisible();
	const plotTop = plot.element().getBoundingClientRect().top;
	const panel = screen.getByRole('region', { name: 'Temperature history', exact: true });
	const panelHeight = panel.element().getBoundingClientRect().height;

	(plot.element() as HTMLElement).focus();
	await userEvent.keyboard('{End}');
	await expect.element(sampledNozzle).toBeVisible();
	await expect.element(plot).toHaveAccessibleDescription(/using the arrow keys/);
	await expect.element(screen.getByText('Host 53.0°C', { exact: true })).toBeVisible();
	await expect.element(liveNozzle).toBeVisible();
	expect(plot.element().getAttribute('aria-valuetext')).toContain('Nozzle: actual 203.0°C');
	await expect.element(latest).toBeVisible();
	expect(plot.element().getBoundingClientRect().top).toBe(plotTop);
	expect(panel.element().getBoundingClientRect().height).toBe(panelHeight);

	await userEvent.keyboard('{ArrowLeft}');
	expect(plot.element().getAttribute('aria-valuetext')).toContain(
		'Nozzle: actual Unavailable, target Unavailable'
	);
	await latest.click();
	await expect.element(plot).toHaveFocus();
	await expect.element(sampledNozzle).not.toBeVisible();
});

test('embedded PID history keeps focus controls above the plot and shows the latest sample', async () => {
	const screen = await render(TemperatureHistory, { samples, sensors, combined: true });
	const all = screen.getByRole('button', { name: 'All sensors', exact: true });
	const plot = screen.getByRole('slider');

	await expect.element(all).toBeVisible();
	await expect.element(plot).toBeVisible();
	expect(all.element().compareDocumentPosition(plot.element())).toBe(
		Node.DOCUMENT_POSITION_FOLLOWING
	);
	await expect
		.element(screen.getByText('Nozzle 203.0°C / 215.0°C target', { exact: true }))
		.toBeVisible();
});

test('the combined Window selector filters samples and clears a pinned selection', async () => {
	const older = { ...samples[0]!, at: now - 10 * 60_000 };
	const screen = await render(TemperatureHistory, {
		samples: [older, ...samples],
		sensors,
		combined: true,
		standalone: true
	});
	const plot = screen.getByRole('slider');
	const window = screen.getByRole('combobox', { name: 'Window', exact: true });
	const latest = screen.getByRole('button', { name: 'Return to latest', exact: true });

	await expect.element(plot).toHaveAttribute('aria-valuemax', '4');
	(plot.element() as HTMLElement).focus();
	await userEvent.keyboard('{Home}');
	await expect.element(latest).toBeVisible();
	await window.selectOptions('5');
	await expect.element(plot).toHaveAccessibleName(/last 5 minutes/);
	await expect.element(plot).toHaveAttribute('aria-valuemax', '3');
	await expect.element(plot).toHaveAttribute('aria-valuenow', '3');
	await expect.element(screen.getByText('Return to latest', { exact: true })).not.toBeVisible();
});

test('combined sensor rows expose readings and focus history without a dropdown', async () => {
	const screen = await render(TemperatureHistory, {
		samples,
		sensors,
		combined: true,
		standalone: true
	});
	const host = screen.getByRole('button', {
		name: 'Focus Host history. Actual 50.0°C. Read-only sensor.'
	});
	await expect.element(host).toBeVisible();
	await host.click();
	await expect.element(host).toHaveAttribute('aria-pressed', 'true');
	await expect.element(screen.getByRole('slider')).toHaveAccessibleName(/Host temperatures/);
	await screen.getByRole('button', { name: 'All sensors', exact: true }).click();
	await expect.element(screen.getByRole('slider')).toHaveAccessibleName(/All sensor temperatures/);
	await screen.rerender({ connected: false });
	await expect
		.element(
			screen.getByRole('button', {
				name: 'Focus Nozzle history. Actual Unavailable. Target Unavailable.'
			})
		)
		.toBeVisible();
	await expect
		.element(screen.getByText('Nozzle 203.0°C / 215.0°C target', { exact: true }))
		.toBeVisible();
	await screen.rerender({ connected: true, unavailable: true });
	await expect.element(screen.getByText('History unavailable · retrying')).toBeVisible();
	await expect.element(screen.getByRole('slider')).toBeVisible();
	await expect
		.element(screen.getByText('Nozzle 203.0°C / 215.0°C target', { exact: true }))
		.toBeVisible();

	await screen.rerender({ unavailable: false });
	await expect.element(host).toBeVisible();
	await expect
		.element(screen.getByText('Nozzle 203.0°C / 215.0°C target', { exact: true }))
		.not.toBeVisible();
});
