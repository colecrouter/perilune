<script lang="ts">
	import { printActionJournal } from '#lib/client/print-action-journal.svelte.js';
	import ActionFeedback from './ActionFeedback.svelte';
	import { isHttpError } from '@sveltejs/kit';
	import { submitActionForm } from '../../routes/actions/actions.remote.js';
	import type {
		emergencyStop,
		reviewSafety,
		submitSafetyAction
	} from '../../routes/safety/safety.remote.js';
	import { onMount, untrack, type Snippet } from 'svelte';
	import type { ActionRecord } from '#lib/domain/printer.js';
	let {
		fields,
		form = submitActionForm,
		receiptBase = '/actions',
		children,
		receipts,
		onAccepted = () => {},
		accountId
	}: {
		fields: Record<string, string>;
		receiptBase?: string;
		children: Snippet<
			[
				{
					pending: boolean;
					uncertain: boolean;
					executing: boolean;
					outcome: ActionRecord | null;
					/** The field name this form's remote function expects. */
					name: (field: string) => string;
				}
			]
		>;
		receipts?: ActionRecord[];
		onAccepted?: (receipt: ActionRecord, submitted: Record<string, string>) => void;
	} & (
		| { form?: typeof submitActionForm; accountId: string }
		| {
				form: typeof emergencyStop | typeof submitSafetyAction | typeof reviewSafety;
				accountId?: never;
		  }
	) = $props();
	// All ordinary forms belong to the rendered operator. Only print commands
	// participate in the print recovery journal.
	const printAction = $derived(['start', 'pause', 'resume', 'cancel'].includes(fields.intent));
	const printAccount = $derived(printAction ? accountId : undefined);
	let enhanced = $state(false);
	onMount(() => {
		enhanced = true;
	});
	let id = $state(crypto.randomUUID()),
		pending = $state(false),
		uncertain = $state(false),
		message = $state(''),
		receipt = $state.raw<ActionRecord | null>(null),
		submittedId = $state('');
	const currentReceipt = $derived(
		receipt ? (receipts?.find((item) => item.id === receipt!.id) ?? receipt) : null
	);
	$effect(() => {
		const observed = receipt && receipts?.find((item) => item.id === receipt!.id);
		if (observed && observed !== receipt) receipt = observed;
	});
	$effect(() => {
		const resolved =
			printAccount && submittedId
				? printActionJournal.resolved(printAccount, submittedId)
				: undefined;
		if (uncertain && resolved) {
			uncertain = false;
			message = '';
			receipt = resolved;
			id = crypto.randomUUID();
		}
	});

	const journalBlocked = $derived(
		Boolean(
			printAccount &&
			printActionJournal.account === printAccount &&
			(printActionJournal.entries.length || printActionJournal.error)
		)
	);
	const executing = $derived(
		!!receipts && !!currentReceipt && ['queued', 'sending'].includes(currentReceipt.status)
	);

	// Several forms on a page share one remote function. The key keeps their state apart.
	const key = $props.id();
	const remote = untrack(() => form).for(key);
	const ordinary = $derived(form === submitActionForm);
	const name = (field: string) => remote.fields[field].as('text').name;
	const submission = remote.enhance(async ({ element, submit }) => {
		if (pending || uncertain || executing || journalBlocked) return;
		if (ordinary && !accountId) {
			message = 'Sign in again before submitting an action.';
			return;
		}
		const account = printAccount;
		const data = new FormData(element);
		const submitted = Object.fromEntries(
			[...data].map(([field, value]) => [field.split('/')[0], String(value)])
		);
		if (account) {
			try {
				printActionJournal.begin(
					account,
					submitted.id,
					submitted.intent === 'start'
						? 'Start print'
						: submitted.intent === 'resume'
							? 'Resume print'
							: submitted.intent === 'pause'
								? 'Pause print'
								: 'Stop print'
				);
			} catch (error) {
				message = error instanceof Error ? error.message : 'Print receipts are unavailable.';
				return;
			}
		}
		pending = true;
		message = '';
		receipt = null;
		submittedId = submitted.id;
		try {
			// Live queries already carry the result. Reloading the page data would only
			// restart them and risk replacing input typed while this was in flight.
			await submit().updates();
			const { result } = remote;
			if (result && 'receipt' in result) {
				receipt = result.receipt;
				id = crypto.randomUUID();
				if (account) printActionJournal.observe(account, [receipt]);
				onAccepted(receipt, submitted);
			}
		} catch (error) {
			if (isHttpError(error) && error.status < 500) {
				if (account) printActionJournal.reject(account, submitted.id);
				message = error.body.message || 'Action rejected. Your input is kept.';
			} else {
				uncertain = true;
				if (account) printActionJournal.unknown(account, submitted.id);
				message =
					'The request may have reached the printer. Check its status before trying again. Nothing will be resent automatically.';
			}
		} finally {
			pending = false;
		}
	});

	// A wrapped toolbar can put a rejection below the viewport. Only reveal
	// it while the operator is still at this form, without taking focus.
	function revealMessage(node: HTMLElement) {
		const form = node.closest('form');
		if (
			!form ||
			(document.activeElement !== document.body && !form.contains(document.activeElement))
		)
			return;
		const bounds = form.getBoundingClientRect();
		if (bounds.top < innerHeight && bounds.bottom > 0)
			node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}
</script>

<form {...submission} aria-busy={pending || executing} data-enhanced={enhanced}>
	<input type="hidden" name={name('id')} value={id} />
	{#if ordinary}<input type="hidden" name={name('accountId')} value={accountId} />{/if}
	{#each Object.entries(fields) as [field, value]}<input
			type="hidden"
			name={name(field)}
			{value}
		/>{/each}
	{@render children({
		pending: pending || executing,
		executing,
		uncertain: uncertain || journalBlocked,
		outcome: currentReceipt,
		name
	})}
	{#if currentReceipt}<ActionFeedback receipt={currentReceipt} {receiptBase} />{/if}
	{#if message}<p role="status" class="action-message" use:revealMessage>
			{message}
			{#if receipt || uncertain}<a href={`${receiptBase}/${receipt?.id ?? submittedId}`}
					>View action status</a
				>{/if}
		</p>{/if}
</form>

<style>
	.action-message {
		font-size: 0.8rem;
		line-height: 1.5;
		margin: 0.5rem 0;
		scroll-margin-block: 0.75rem;
		max-width: 40rem;
	}
	.action-message a {
		color: var(--accent);
	}
	form {
		min-width: 0;
	}
</style>
