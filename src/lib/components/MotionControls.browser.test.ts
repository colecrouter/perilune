import { userEvent } from 'vite-plus/test/browser';
import { error as reject } from '@sveltejs/kit';
import { expect, test, vi } from 'vite-plus/test';
import { page } from 'vite-plus/test/browser';
import { render } from 'vitest-browser-svelte';
import MotionControls from './MotionControls.svelte';
import { initialSnapshot, type ActionRecord, type PrinterCommand } from '#lib/domain/printer.js';
import '#lib/styles.css';
const idle = () => {
	const state = initialSnapshot();
	state.job.state = 'cancelled';
	return state;
};
const movementReceipt = (
	id: string,
	status: ActionRecord['status'] = 'completed',
	message: string | null = null
): ActionRecord => ({ id, status, message, label: 'Move X 111 mm', createdAt: Date.now() });
const acceptMovement = async (_command: PrinterCommand, id: string) => movementReceipt(id);

test('the segmented step selector controls fine jogging while preserving other axes', async () => {
	const onSubmit = vi.fn(acceptMovement);
	await render(MotionControls, { snapshot: idle(), onSubmit });
	await page.getByRole('radio', { name: '10 mm', exact: true }).click();
	await expect.element(page.getByRole('radio', { name: '10 mm', exact: true })).toBeChecked();
	await page.getByRole('button', { name: 'X −', exact: true }).click();
	expect(onSubmit).toHaveBeenCalledWith(
		{
			type: 'move',
			target: { x: 100 },
			expectedPosition: { x: 110, y: 110, z: 20 }
		},
		expect.any(String)
	);
});
test('typing previews movement and rejects stale destinations without clearing the input', async () => {
	const onSubmit = vi.fn(acceptMovement);
	const state = idle();
	const component = await render(MotionControls, { snapshot: state, onSubmit });
	await page.getByRole('spinbutton', { name: 'X (mm)', exact: true }).fill('30');
	expect(onSubmit).not.toHaveBeenCalled();
	await expect.element(page.getByRole('button', { name: 'Move here', exact: true })).toBeEnabled();
	await component.rerender({
		snapshot: { ...state, motion: { ...state.motion, position: { x: 100, y: 110, z: 20 } } }
	});
	await expect
		.element(page.getByText('The printer moved after this preview.', { exact: false }))
		.toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Move here', exact: true })).toBeDisabled();
	await expect
		.element(page.getByRole('spinbutton', { name: 'X (mm)', exact: true }))
		.toHaveValue(30);
});
test('near-bed lowering needs clearance and typed Z limits explain rejection', async () => {
	const onSubmit = vi.fn(acceptMovement);
	await render(MotionControls, { snapshot: idle(), onSubmit });
	await page.getByRole('spinbutton', { name: 'Z (mm)', exact: true }).fill('0');
	await expect.element(page.getByRole('button', { name: 'Move here', exact: true })).toBeDisabled();
	await page.getByRole('checkbox', { name: 'I checked bed clearance before lowering' }).click();
	await page.getByRole('button', { name: 'Move here', exact: true }).click();
	expect(onSubmit).toHaveBeenCalledWith(
		{
			type: 'move',
			target: { x: 110, y: 110, z: 0 },
			expectedPosition: { x: 110, y: 110, z: 20 },
			confirmedLowering: true
		},
		expect.any(String)
	);
	await page.getByRole('spinbutton', { name: 'Z (mm)', exact: true }).fill('300');
	await expect.element(page.getByText('Z must be 0–250 mm.', { exact: false })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Move here', exact: true })).toBeDisabled();
});
test('printing, reconnecting and viewer permissions disable physical controls with reasons', async () => {
	const onSubmit = vi.fn();
	const component = await render(MotionControls, { snapshot: initialSnapshot(), onSubmit });
	await expect.element(page.getByRole('button', { name: 'Home All', exact: true })).toBeDisabled();
	await component.rerender({ snapshot: idle(), transportConnected: false });
	await expect.element(page.getByRole('button', { name: 'X +', exact: true })).toBeDisabled();
	expect(document.body.textContent).not.toMatch(/reconnecting/i);
	await expect.element(page.getByRole('button', { name: 'Home All', exact: true })).toBeDisabled();
	await component.rerender({ transportConnected: true, canOperate: false });
	await expect.element(page.getByRole('button', { name: 'X +', exact: true })).toBeDisabled();
	expect(onSubmit).not.toHaveBeenCalled();
});
test('terminal failures stay visible and Z jogs disable at their boundary', async () => {
	const state = idle();
	state.motion.position.z = 0;
	state.actions = [
		{
			id: 'fixture',
			label: 'Move X 0 mm',
			status: 'unknown',
			createdAt: Date.now(),
			message: 'Connection lost during sending. This action will not be retried.'
		}
	];
	await render(MotionControls, { snapshot: state, onSubmit: vi.fn() });
	await expect.element(page.getByRole('button', { name: 'Z −', exact: true })).toBeDisabled();
	await expect
		.element(page.getByText('Connection lost during sending. This action will not be retried.'))
		.toBeVisible();
});

test('a lost jog reply blocks movement until its own terminal receipt arrives after reconnect', async () => {
	const state = idle();
	const onSubmit = vi.fn(acceptMovement).mockRejectedValue(Error('Browser lost the response'));
	const onCheckReceipt = vi.fn();
	const component = await render(MotionControls, { snapshot: state, onSubmit, onCheckReceipt });
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	const draft = page.getByRole('spinbutton', { name: 'Y (mm)', exact: true });
	await draft.fill('140');
	await jog.click();
	const [, id] = onSubmit.mock.calls[0];
	await expect.element(page.getByText(/The command may have run/)).toBeVisible();
	await expect.element(jog).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Move here' })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Disengage motors' })).toBeDisabled();
	await component.rerender({
		transportConnected: false,
		snapshot: { ...state, actions: [movementReceipt(crypto.randomUUID())] }
	});
	await expect.element(page.getByRole('button', { name: 'Check movement status' })).toBeDisabled();
	await component.rerender({
		transportConnected: true,
		snapshot: { ...state, actions: [movementReceipt(id, 'sending')] }
	});
	await expect.element(jog).toBeDisabled();
	await expect
		.element(
			page.getByRole('group', { name: 'Quick movement' }).getByText('In progress', { exact: true })
		)
		.toBeVisible();
	await component.rerender({
		snapshot: {
			...state,
			actions: [movementReceipt(id)],
			motion: { ...state.motion, position: { ...state.motion.position, x: 111 } }
		}
	});
	await expect
		.element(page.getByText('Check the reported position before another move.', { exact: true }))
		.toBeVisible();
	await expect.element(jog).toBeEnabled();
	await expect.element(draft).toHaveValue(140);
	expect(onSubmit).toHaveBeenCalledTimes(1);
	expect(onCheckReceipt).not.toHaveBeenCalled();
});

test('failed receipt checks keep the same motion ID until a failed receipt is confirmed', async () => {
	const onSubmit = vi
		.fn(acceptMovement)
		.mockImplementationOnce(async () => reject(503, 'Unavailable.'));
	const onCheckReceipt = vi
		.fn(async (id: string) => movementReceipt(id, 'failed', 'Move expired.'))
		.mockRejectedValueOnce(Error('Receipt response lost'));
	await render(MotionControls, { snapshot: idle(), onSubmit, onCheckReceipt });
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	await jog.click();
	const [, id] = onSubmit.mock.calls[0];
	const check = page.getByRole('button', { name: 'Check movement status' });
	await check.click();
	await expect.element(page.getByText(/Could not check movement status/)).toBeVisible();
	await expect.element(jog).toBeDisabled();
	await check.click();
	await expect.element(page.getByText(/Move expired/)).toBeVisible();
	await expect.element(jog).toBeEnabled();
	expect(onCheckReceipt.mock.calls).toEqual([[id], [id]]);
	expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('an unknown live receipt keeps motion blocked until owner recovery is recorded', async () => {
	const state = { ...idle(), mode: 'moonraker' as const, liveControls: true };
	const onSubmit = vi.fn(acceptMovement).mockRejectedValue(Error('Browser lost the response'));
	const onCheckReceipt = vi.fn(async (id: string) => movementReceipt(id, 'unknown'));
	const component = await render(MotionControls, { snapshot: state, onSubmit, onCheckReceipt });
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	await jog.click();
	const [, id] = onSubmit.mock.calls[0];
	await page.getByRole('button', { name: 'Check movement status' }).click();
	await expect.element(page.getByText('Outcome uncertain', { exact: true })).toBeVisible();
	await expect.element(jog).toBeDisabled();
	await expect
		.element(page.getByRole('link', { name: 'Review printer recovery' }))
		.toHaveAttribute('href', '/recovery');
	await component.rerender({
		snapshot: { ...state, actions: [{ ...movementReceipt(id, 'unknown'), reviewedAt: Date.now() }] }
	});
	await expect.element(jog).toBeEnabled();
	expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('an unknown simulator receipt requires reviewing the reported position', async () => {
	const onSubmit = vi.fn(acceptMovement).mockRejectedValue(Error('Browser lost the response'));
	const onCheckReceipt = vi.fn(async (id: string) => movementReceipt(id, 'unknown'));
	await render(MotionControls, { snapshot: idle(), onSubmit, onCheckReceipt });
	const jog = page.getByRole('button', { name: 'X +', exact: true });
	await jog.click();
	await page.getByRole('button', { name: 'Check movement status' }).click();
	await expect.element(jog).toBeDisabled();
	await page.getByRole('button', { name: 'I checked the simulator position' }).click();
	await expect.element(jog).toBeEnabled();
	expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('narrow screens pair jog directions and collapse only completed movements', async () => {
	const { innerWidth, innerHeight } = window;
	await page.viewport(320, 800);
	try {
		const state = idle();
		state.actions = [
			{
				id: '1',
				label: 'Move Z 1 mm',
				status: 'failed',
				createdAt: 2,
				message: 'Check clearance.'
			},
			{ id: '2', label: 'Move Y 4 mm', status: 'completed', createdAt: 1, message: null }
		];
		await render(MotionControls, { snapshot: state, onSubmit: vi.fn() });
		let bottom = 0;
		for (const axis of ['X', 'Y', 'Z']) {
			const rect = (sign: string) =>
				page
					.getByRole('button', { name: `${axis} ${sign}`, exact: true })
					.element()
					.getBoundingClientRect();
			const left = rect('−');
			const right = rect('+');
			expect(left.top).toBe(right.top);
			expect(left.top).toBeGreaterThanOrEqual(bottom);
			expect(left.right).toBeLessThan(right.left);
			expect(right.right).toBeLessThanOrEqual(320);
			bottom = right.bottom;
		}
		await expect.element(page.getByText('Check clearance.')).toBeVisible();
		await expect.element(page.getByText('Move Y 4 mm')).not.toBeVisible();
		await page.getByText('Completed movements').click();
		await expect.element(page.getByText('Move Y 4 mm')).toBeVisible();
	} finally {
		await page.viewport(innerWidth, innerHeight);
	}
});

test('Home All and confirmed motor release have explicit commands', async () => {
	const onSubmit = vi.fn(acceptMovement);
	const state = idle();
	state.motion.homed = [];
	await render(MotionControls, { snapshot: state, onSubmit });
	await page.getByRole('button', { name: 'Home All', exact: true }).click();
	expect(onSubmit).toHaveBeenCalledWith({ type: 'home', axes: 'all' }, expect.any(String));
	onSubmit.mockClear();
	await page.getByRole('button', { name: 'Disengage motors', exact: true }).click();
	expect(onSubmit).not.toHaveBeenCalled();
	await expect.element(page.getByText('Support the gantry:', { exact: false })).toBeVisible();
	await page
		.getByRole('dialog')
		.getByRole('button', { name: 'Disengage motors', exact: true })
		.click();
	expect(onSubmit).toHaveBeenCalledWith(
		{ type: 'releaseMotors', axes: 'all', confirmed: true },
		expect.any(String)
	);
});

test('the vertical Z scale previews without executing movement', async () => {
	const onSubmit = vi.fn(acceptMovement);
	await render(MotionControls, { snapshot: idle(), onSubmit });
	await page.getByRole('slider', { name: 'Z height preview', exact: true }).click();
	expect(onSubmit).not.toHaveBeenCalled();
	await expect.element(page.getByRole('button', { name: 'Move here', exact: true })).toBeEnabled();
});

test('already homed axes disable homing, and motor release makes homing available again', async () => {
	const state = idle();
	const onSubmit = vi.fn();
	const component = await render(MotionControls, { snapshot: state, onSubmit });
	await expect.element(page.getByRole('button', { name: 'Home All', exact: true })).toBeDisabled();
	await expect
		.element(page.getByText('All axes are already homed.', { exact: false }))
		.toBeVisible();
	await component.rerender({ snapshot: { ...state, motion: { ...state.motion, homed: [] } } });
	await expect.element(page.getByRole('button', { name: 'Home All', exact: true })).toBeEnabled();
	expect(onSubmit).not.toHaveBeenCalled();
});

test('motor dialog focuses the safe action, traps focus and restores it on Escape without sending', async () => {
	const onSubmit = vi.fn();
	await render(MotionControls, { snapshot: idle(), onSubmit });
	const trigger = page.getByRole('button', { name: 'Disengage motors', exact: true });
	await trigger.click();
	const dialog = page.getByRole('dialog');
	await expect.element(dialog).toBeVisible();
	await expect.element(dialog.getByRole('button', { name: 'Keep motors engaged' })).toHaveFocus();
	await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
	await expect
		.element(dialog.getByRole('button', { name: 'Disengage motors', exact: true }))
		.toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog).not.toBeInTheDocument();
	await expect.element(trigger).toHaveFocus();
	expect(onSubmit).not.toHaveBeenCalled();
});
test('motor dialog retains rejections and prevents dismissal or duplicate submission while pending', async () => {
	let finish!: () => void;
	const onSubmit = vi
		.fn(acceptMovement)
		.mockImplementationOnce(async () => reject(409, 'Printer became busy.'))
		.mockImplementationOnce(
			(_command, id) => new Promise((resolve) => (finish = () => resolve(movementReceipt(id))))
		);
	await render(MotionControls, { snapshot: idle(), onSubmit });
	await page.getByRole('button', { name: 'Disengage motors', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Disengage motors', exact: true }).click();
	await expect.element(dialog.getByRole('alert')).toHaveTextContent('Printer became busy.');
	await dialog.getByRole('button', { name: 'Disengage motors', exact: true }).click();
	await expect.element(dialog.getByRole('button', { name: 'Disengaging…' })).toBeDisabled();
	await expect.element(dialog.getByRole('button', { name: 'Keep motors engaged' })).toBeDisabled();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog).toBeVisible();
	finish();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(onSubmit).toHaveBeenCalledTimes(2);
});
