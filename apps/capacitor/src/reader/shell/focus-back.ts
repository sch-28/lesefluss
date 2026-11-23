/**
 * For a reader dialog opened without a Trigger, whose default close focus
 * would land on the body and stop the keys paging: focus goes back to
 * `before` while it is still there, else to the book view in `host`.
 */
export function focusBack(event: Event, host: HTMLElement | null, before: HTMLElement | null) {
	event.preventDefault();
	const back =
		before?.isConnected && before !== before.ownerDocument.body
			? before
			: host?.querySelector<HTMLElement>("[tabindex]");
	back?.focus({ preventScroll: true });
}
