import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser';
import { render } from 'vitest-browser-svelte';
import { EditorView } from '@codemirror/view';
import ConfigurationEditor from './ConfigurationEditor.svelte';
import {
	invalidSource,
	previousSource,
	recoveryScenario
} from '../../../stories/fixtures/klipper.js';
import { configParts, type ConfigSave, type ConfigDocument } from '#lib/domain/configuration.js';
// Unit tests isolate optional reference loading; production smoke exercises the real artifact.
beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('reference offline'))));
afterEach(() => vi.unstubAllGlobals());
const tail =
	'\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.\n#*#\n#*# [probe]\n#*# z_offset = 1.2\n';
const file = (
	path = 'printer.cfg',
	text = '[printer]\nmax_velocity: 200 # keep\n' + tail
): ConfigDocument => ({
	path,
	text,
	version: 'original',
	updatedAt: 1,
	source: 'simulator',
	backups: []
});
const callbacks = (doc: ConfigDocument) => ({
	onRead: vi.fn().mockResolvedValue(doc),
	onSave: vi.fn().mockResolvedValue({ path: doc.path, version: 'saved', updatedAt: 2 }),
	onBackup: vi.fn().mockResolvedValue(doc.text)
});
test('editor checks distinguish a verified saved file startup failure from new drafts and other files', async () => {
	const doc = { ...file('printer.cfg', invalidSource), source: 'moonraker' as const };
	const other = {
		...file('macros.cfg', '[gcode_macro PLAY]\ngcode:\n  G28\n'),
		source: 'moonraker' as const
	};
	const application = recoveryScenario('error').application!;
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc, other],
		application,
		...callbacks(doc)
	});
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	const startup = screen.getByRole('link', { name: 'Review startup error' });
	const checks = screen.getByText('Editor checks · 0 findings', { exact: true });
	await expect.element(checks).toBeVisible();
	await expect.element(startup).toHaveAttribute('href', '#configuration-recovery');
	await screen.rerender({ document: other });
	await expect
		.element(screen.getByRole('heading', { name: other.path, exact: true }))
		.toBeVisible();
	await expect.element(checks).toBeVisible();
	await expect.element(startup).not.toBeInTheDocument();
	await screen.rerender({ document: doc });
	await expect.element(startup).toBeVisible();
	for (const next of [
		{ ...application, writeVerified: false },
		{ ...application, diagnostic: null },
		{ ...application, mode: 'discard' as const },
		recoveryScenario('ready').application
	]) {
		await screen.rerender({ application: next });
		await expect.element(startup).not.toBeInTheDocument();
	}
	await screen.rerender({ application });
	await expect.element(startup).toBeVisible();
	await screen.getByRole('textbox', { name: 'Editable configuration source' }).fill(previousSource);
	await expect.element(startup).not.toBeInTheDocument();
	await expect.element(checks).toBeVisible();
});

test.each([
	[320, 740],
	[390, 844],
	[1280, 720]
])('expanded save details leave the first source lines visible at %sx%s', async (width, height) => {
	const originalViewport = { width: window.innerWidth, height: window.innerHeight };
	await page.viewport(width, height);
	try {
		const doc = { ...file('printer.cfg', invalidSource), source: 'moonraker' as const };
		const screen = await render(ConfigurationEditor, {
			document: doc,
			files: [doc],
			application: recoveryScenario('error').application,
			...callbacks(doc)
		});
		await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
		const source = screen.getByRole('textbox', { name: 'Editable configuration source' });
		await expect.element(source).toHaveClass('cm-content');
		await screen.getByText('No changes · save details').click();
		window.scrollTo(0, document.documentElement.scrollHeight);
		(screen.getByRole('button', { name: 'Suggestions' }).element() as HTMLElement).focus();
		await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
		await expect.element(source).toHaveFocus();
		const modifier = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
		await userEvent.keyboard(`{${modifier}>}{End}{Home}{/${modifier}}`);

		const editor = EditorView.findFromDOM(source.element() as HTMLElement)!;
		expect(editor.state.selection.main.head).toBe(0);
		const firstLines = Array.from(editor.contentDOM.querySelectorAll('.cm-line')).slice(0, 3);
		expect(firstLines[2]?.textContent).toBe('bad: 1');
		await expect
			.poll(() =>
				firstLines.every((line) => {
					const { left, top, bottom } = line.getBoundingClientRect();
					return line.contains(document.elementFromPoint(left + 10, (top + bottom) / 2));
				})
			)
			.toBe(true);

		await userEvent.keyboard('#');
		await screen.getByRole('button', { name: 'Review changes…' }).click();
		await expect.element(screen.getByRole('dialog')).toBeVisible();
	} finally {
		await page.viewport(originalViewport.width, originalViewport.height);
	}
});

test('guided edits preserve raw comments and generated suffix, and save only after diff confirmation', async () => {
	const doc = file();
	const calls = callbacks(doc);
	calls.onRead.mockResolvedValue({
		...doc,
		text: doc.text.replace('200 #', '180 #'),
		version: 'saved'
	});
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	await screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }).fill('180');
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await expect
		.poll(() =>
			EditorView.findFromDOM(
				screen
					.getByRole('textbox', { name: 'Editable configuration source' })
					.element() as HTMLElement
			)?.state.doc.toString()
		)
		.toBe('[printer]\nmax_velocity: 180 # keep\n');
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await expect.element(screen.getByRole('button', { name: 'Save simulator file' })).toBeDisabled();
	await screen.getByRole('checkbox', { name: 'I reviewed the source changes.' }).click();
	await screen.getByRole('button', { name: 'Save simulator file' }).click();
	expect(calls.onSave).toHaveBeenCalledWith(
		expect.objectContaining({
			expectedVersion: 'original',
			text: doc.text.replace('200 #', '180 #')
		})
	);
	expect(configParts(calls.onSave.mock.calls[0]![0].text).generated).toBe(tail);
	await expect.element(screen.getByRole('button', { name: 'Review changes…' })).toBeDisabled();
});
test('incoming revisions and file switches keep drafts, and a checked newer version blocks overwrite', async () => {
	const doc = file();
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc, file('macros.cfg', '[gcode_macro EXAMPLE]\ngcode:\n    G28\n')],
		...calls
	});
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await screen
		.getByRole('textbox', { name: 'Editable configuration source' })
		.fill('[printer]\nmax_velocity: 180 # mine\n');
	await screen.rerender({
		document: file('macros.cfg', '[gcode_macro EXAMPLE]\ngcode:\n    G28\n')
	});
	await expect
		.poll(() =>
			EditorView.findFromDOM(
				screen
					.getByRole('textbox', { name: 'Editable configuration source' })
					.element() as HTMLElement
			)?.state.doc.toString()
		)
		.toBe('[gcode_macro EXAMPLE]\ngcode:\n    G28\n');
	await screen.rerender({
		document: { ...doc, version: 'newer', text: doc.text.replace('200', '250') }
	});
	await expect
		.poll(() =>
			EditorView.findFromDOM(
				screen
					.getByRole('textbox', { name: 'Editable configuration source' })
					.element() as HTMLElement
			)?.state.doc.toString()
		)
		.toBe('[printer]\nmax_velocity: 180 # mine\n');
	await expect
		.element(screen.getByRole('heading', { name: 'A newer saved file exists' }))
		.toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Review changes…' })).toBeDisabled();
	expect(calls.onSave).not.toHaveBeenCalled();
});
test('live drafts can be reviewed but never call save', async () => {
	const doc = {
		...file('printer.cfg', '[printer]\nmax_velocity: 200\n'),
		source: 'moonraker' as const
	};
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await screen
		.getByRole('textbox', { name: 'Editable configuration source' })
		.fill('[printer]\nmax_velocity: 180\n');
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await expect
		.element(screen.getByRole('button', { name: 'Export reviewed draft' }))
		.toBeDisabled();
	expect(calls.onSave).not.toHaveBeenCalled();
});

test('live apply requires fresh restart consent after becoming unavailable', async () => {
	const doc = { ...file(), source: 'moonraker' as const };
	const calls = callbacks(doc);
	const onApply = vi.fn(async (_request: ConfigSave) => {});
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc],
		...calls,
		applicationEnabled: true,
		onApply
	});
	const velocity = screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
	await velocity.fill('180');
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	const reviewed = screen.getByRole('checkbox', { name: 'I reviewed the source changes.' });
	const restart = screen.getByRole('checkbox', { name: /Restart Klipper after saving/ });
	const apply = screen.getByRole('button', { name: 'Apply and restart Klipper' });
	await reviewed.click();
	await restart.click();
	await expect.element(apply).toBeEnabled();
	(reviewed.element() as HTMLElement).focus();

	await screen.rerender({ applicationEnabled: false });
	await expect.element(restart).not.toBeInTheDocument();
	await expect.element(screen.getByRole('button', { name: 'Export reviewed draft' })).toBeEnabled();
	await screen.rerender({ applicationEnabled: true });
	await expect.element(restart).not.toBeChecked();
	await expect.element(apply).toBeDisabled();
	await expect.element(reviewed).toBeChecked();
	await expect
		.element(screen.getByLabelText('Proposed source'))
		.toHaveTextContent('max_velocity: 180 # keep');
	await restart.click();
	await expect.element(apply).toBeEnabled();
	await screen.getByRole('button', { name: 'Keep editing' }).click();
	await expect.element(velocity).toHaveValue(180);
	expect(onApply).not.toHaveBeenCalled();
	expect(calls.onSave).not.toHaveBeenCalled();
});

test('a draft edit invalidates restart consent for an open review', async () => {
	const doc = { ...file(), source: 'moonraker' as const };
	const onApply = vi.fn(async (_request: ConfigSave) => {});
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc],
		...callbacks(doc),
		applicationEnabled: true,
		onApply
	});
	const velocity = screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
	await velocity.fill('180');
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	const source = screen.getByRole('textbox', { name: 'Editable configuration source' });
	await expect.element(source).toHaveClass('cm-content');
	const editor = EditorView.findFromDOM(source.element() as HTMLElement)!;
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	const reviewed = screen.getByRole('checkbox', { name: 'I reviewed the source changes.' });
	await reviewed.click();
	const restart = screen.getByRole('checkbox', { name: /Restart Klipper after saving/ });
	const apply = screen.getByRole('button', { name: 'Apply and restart Klipper' });
	await restart.click();
	await expect.element(apply).toBeEnabled();

	const offset = editor.state.doc.toString().indexOf('180');
	editor.dispatch({ changes: { from: offset, to: offset + 3, insert: '170' } });
	await expect.element(apply).toBeDisabled();
	await expect.element(restart).toBeDisabled();
	editor.dispatch({ changes: { from: offset, to: offset + 3, insert: '180' } });
	await expect.element(restart).not.toBeChecked();
	await expect.element(apply).toBeDisabled();
	await screen.getByRole('button', { name: 'Keep editing' }).click();
	await expect.element(source).toBeVisible();
	expect(EditorView.findFromDOM(source.element() as HTMLElement)).toBe(editor);
	expect(editor.state.doc.toString()).toBe(
		configParts(doc.text).editable.replace('200 #', '180 #')
	);
	expect(onApply).not.toHaveBeenCalled();
});

test('rejected guided input visibly reverts before another field can be reviewed', async () => {
	const doc = file('printer.cfg', '[printer]\nmax_velocity: 200\nmax_accel: 2500\n');
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	await screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }).fill('90000');
	await screen.getByRole('spinbutton', { name: 'Maximum acceleration', exact: true }).fill('2000');
	await expect
		.element(screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }))
		.toHaveValue(200);
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await expect
		.poll(() =>
			EditorView.findFromDOM(
				screen
					.getByRole('textbox', { name: 'Editable configuration source' })
					.element() as HTMLElement
			)?.state.doc.toString()
		)
		.toBe('[printer]\nmax_velocity: 200\nmax_accel: 2000\n');
});

test('CodeMirror edits preserve BOM, CRLF, comments and the protected suffix through reviewed save', async () => {
	const text = '\uFEFF[printer]\r\nmax_velocity: 200 # keep\r\n' + tail.replace(/\n/g, '\r\n');
	const doc = file('printer.cfg', text);
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await screen
		.getByRole('textbox', { name: 'Editable configuration source' })
		.fill(text.replace(/\r\n/g, '\n').split('\n#*#')[0]!.replace('200 #', '180 #'));
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await screen.getByRole('checkbox', { name: 'I reviewed the source changes.' }).click();
	await screen.getByRole('button', { name: 'Save simulator file' }).click();
	expect(calls.onSave).toHaveBeenCalledWith(
		expect.objectContaining({ text: text.replace('200 #', '180 #') })
	);
});
test('calibration staging preserves other edits and uses the existing reviewed save', async () => {
	const doc = file(
		'printer.cfg',
		'[extruder]\nrotation_distance: 7.5 # keep\ngear_ratio: 50:10\n[printer]\nmax_velocity: 200\n' +
			tail
	);
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc],
		...calls,
		calibrationProposal: {
			id: 'proposal',
			ownerId: 'owner',
			source: 'simulator',
			createdAt: Date.now(),
			measurement: {
				rotationDistance: 7.5,
				before: 70,
				after: 22,
				actual: 48,
				proposed: 7.2,
				repeat: false
			}
		}
	});
	await screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }).fill('180');
	await screen.getByRole('checkbox', { name: /repeated the measurement/ }).click();
	await screen.getByRole('button', { name: 'Add to this draft' }).click();
	await expect
		.element(screen.getByRole('spinbutton', { name: 'Extruder rotation distance', exact: true }))
		.toHaveValue(7.2);
	await expect
		.element(screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }))
		.toHaveValue(180);
	expect(calls.onSave).not.toHaveBeenCalled();
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await screen.getByRole('checkbox', { name: 'I reviewed the source changes.' }).click();
	await screen.getByRole('button', { name: 'Save simulator file' }).click();
	expect(calls.onSave).toHaveBeenCalledWith(
		expect.objectContaining({
			expectedVersion: 'original',
			text: doc.text.replace('7.5', '7.200').replace('200\n', '180\n')
		})
	);
});

test('unsupported files open as source and explicit editor choices stay with each file', async () => {
	const printer = file();
	const macro = file('macros.cfg', '[gcode_macro LOAD]\ngcode:\n  M105\n');
	const other = file('machine.cfg');
	const screen = await render(ConfigurationEditor, {
		document: printer,
		files: [printer, macro, other],
		...callbacks(printer)
	});
	await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
	await screen.rerender({ document: macro });
	await expect
		.element(screen.getByRole('button', { name: 'Raw source', exact: true }))
		.toHaveAttribute('aria-pressed', 'true');
	await expect
		.element(screen.getByRole('button', { name: 'Explained settings', exact: true }))
		.toBeDisabled();
	await screen.getByRole('button', { name: 'Edit LOAD · line 1', exact: true }).click();
	await expect
		.element(screen.getByRole('textbox', { name: 'Editable configuration source', exact: true }))
		.toBeVisible();
	await screen.rerender({ document: other });
	await expect
		.element(screen.getByRole('button', { name: 'Explained settings', exact: true }))
		.toHaveAttribute('aria-pressed', 'true');
	await screen.rerender({ document: printer });
	await expect
		.element(screen.getByRole('button', { name: 'Raw source', exact: true }))
		.toHaveAttribute('aria-pressed', 'true');
});

test('saved Klipper revisions open read-only and file search keeps the current editor', async () => {
	const printer = file();
	const revision = {
		...file('printer-20261018_123456.cfg'),
		backups: [{ id: 'older', createdAt: 1, actor: 'Fixture' }]
	};
	const other = file('macros/tool.cfg');
	const calls = callbacks(revision);
	const screen = await render(ConfigurationEditor, {
		document: revision,
		files: [printer, revision, other],
		...calls
	});
	await expect.element(screen.getByText(/Read-only saved revision of/)).toBeVisible();
	await screen.getByRole('combobox', { name: 'Backup', exact: true }).selectOptions('older');
	await expect
		.element(screen.getByRole('button', { name: 'Load backup into draft…', exact: true }))
		.toBeDisabled();
	expect(calls.onBackup).not.toHaveBeenCalled();
	await expect
		.element(screen.getByRole('textbox', { name: 'Editable configuration source', exact: true }))
		.toHaveAttribute('contenteditable', 'false');
	await expect
		.element(screen.getByRole('searchbox', { name: 'Find a file' }))
		.not.toBeInTheDocument();
	await screen.getByRole('button', { name: /Browse files/ }).click();
	await screen.getByRole('searchbox', { name: 'Find a file' }).fill('no matching file');
	await expect.element(screen.getByText('No matching files.', { exact: true })).toBeVisible();
	await expect
		.element(screen.getByRole('heading', { name: revision.path, exact: true }))
		.toBeVisible();
	expect(calls.onSave).not.toHaveBeenCalled();
});

test('a draft newly recognized as a saved revision cannot retain an open save review', async () => {
	const revision = file('printer-20261018_123456.cfg');
	const calls = callbacks(revision);
	const screen = await render(ConfigurationEditor, {
		document: revision,
		files: [revision],
		...calls
	});
	await screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }).fill('180');
	await screen.getByRole('button', { name: 'Review changes…', exact: true }).click();
	await expect.element(screen.getByRole('dialog')).toBeVisible();
	await screen.rerender({ files: [revision, file()] });
	await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('button', { name: 'Review changes…', exact: true }))
		.toBeDisabled();
	await expect
		.element(screen.getByRole('button', { name: 'Export draft', exact: true }))
		.toBeEnabled();
	expect(calls.onSave).not.toHaveBeenCalled();
});

test('filtering explained settings preserves edits and reviews the complete draft', async () => {
	const doc = file(
		'printer.cfg',
		'[printer]\nmax_velocity: 200\n[extruder]\nrotation_distance: 22\n'
	);
	const calls = callbacks(doc);
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	await screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }).fill('180');
	await screen
		.getByRole('searchbox', { name: 'Find a setting', exact: true })
		.fill('rotation_distance');
	await expect
		.element(screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true }))
		.not.toBeInTheDocument();
	await expect
		.element(screen.getByRole('spinbutton', { name: 'Extruder rotation distance', exact: true }))
		.toHaveValue(22);
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await expect
		.element(screen.getByLabelText('Proposed source'))
		.toHaveTextContent('max_velocity: 180');
	expect(calls.onSave).not.toHaveBeenCalled();
});

test('failed version checks do not move edited settings or replace their draft', async () => {
	const doc = file();
	const calls = callbacks(doc);
	calls.onRead.mockRejectedValue(new Error('Saved version unavailable. '.repeat(20)));
	const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
	const input = screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
	await input.fill('180');
	const top = () => input.element().getBoundingClientRect().top + window.scrollY;
	const initialTop = top();
	await screen.getByRole('button', { name: 'Check saved version' }).click();
	await expect.element(screen.getByRole('alert')).toBeVisible();
	expect(top()).toBe(initialTop);
	await expect.element(input).toHaveValue(180);
});

test.each([true, false])(
	'after a restore, reload the file without replacing unsaved edits (dirty: %s)',
	async (dirty) => {
		const doc = { ...file(), source: 'moonraker' as const };
		const calls = callbacks(doc);
		calls.onRead.mockResolvedValue({
			...doc,
			text: doc.text.replace('200', '210'),
			version: 'restored'
		});
		const screen = await render(ConfigurationEditor, { document: doc, files: [doc], ...calls });
		const velocity = screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
		await expect.element(velocity).toHaveValue(200);
		if (dirty) await velocity.fill('180');
		await screen.component.reconcileSavedFile({
			...recoveryScenario('ready').application!,
			mode: 'revert'
		});
		await expect.element(velocity).toHaveValue(dirty ? 180 : 210);
		await screen.getByRole('button', { name: 'Raw source', exact: true }).click();
		await screen.getByRole('button', { name: 'Explained settings' }).click();
		await expect.element(velocity).toHaveValue(dirty ? 180 : 210);
		const conflict = screen.getByRole('heading', { name: 'A newer saved file exists' });
		if (dirty) await expect.element(conflict).toBeVisible();
		else await expect.element(conflict).not.toBeInTheDocument();
		await expect.element(screen.getByRole('button', { name: 'Review changes…' })).toBeDisabled();
		expect(calls.onSave).not.toHaveBeenCalled();
	}
);

test('a confirmed write with a failed startup updates the baseline and preserves edits made during restart', async () => {
	const doc = { ...file(), source: 'moonraker' as const };
	const calls = callbacks(doc);
	const onApply = vi.fn(async (_request: ConfigSave) => {});
	const screen = await render(ConfigurationEditor, {
		document: doc,
		files: [doc],
		...calls,
		applicationEnabled: true,
		onApply
	});
	const velocity = screen.getByRole('spinbutton', { name: 'Maximum velocity', exact: true });
	await velocity.fill('180');
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await screen.getByRole('checkbox', { name: 'I reviewed the source changes.' }).click();
	await screen.getByRole('checkbox', { name: /Restart Klipper after saving/ }).click();
	await screen.getByRole('button', { name: 'Apply and restart Klipper' }).click();
	const submitted = onApply.mock.calls[0]![0];
	await velocity.fill('170');
	calls.onRead.mockResolvedValue({ ...doc, text: submitted.text, version: 'submitted' });
	await screen.component.reconcileSavedFile({
		...recoveryScenario('error').application!,
		id: submitted.id
	});
	await expect.element(velocity).toHaveValue(170);
	await screen.getByRole('button', { name: 'Review changes…' }).click();
	await expect
		.element(screen.getByLabelText('Previous source'))
		.toHaveTextContent('max_velocity: 180 # keep');
	await expect
		.element(screen.getByLabelText('Proposed source'))
		.toHaveTextContent('max_velocity: 170 # keep');
});
