/**
 * For a reader dialog opened without a Trigger, whose default close focus
 * would land on the body and stop the keys paging: focus goes back to
 * `before` while it is still there, else to the book view in `host`.
 */
export function focusBack(event: Event, host: HTMLElement | null, before: HTMLElement | null) {
	event.preventDefault();
	if (before?.isConnected && before !== before.ownerDocument.body)
		before.focus({ preventScroll: true });
	else focusBook(host);
}

/** The book's view takes the keys again. */
export function focusBook(host: HTMLElement | null) {
	host?.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
}
