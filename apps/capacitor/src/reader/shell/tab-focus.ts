/**
 * Marks `el` with `data-tab-focus` while it holds a focus reached by Tab.
 * Not `:focus-visible`: Chromium also matches that after a pointer re-focus
 * followed by an arrow, PageDown or Space key, which would frame the book
 * during ordinary key reading (page turners, e-ink).
 */
export function markTabFocus(el: HTMLElement): () => void {
	const doc = el.ownerDocument;
	let isTabbing = false;
	const onKey = (e: KeyboardEvent) => {
		isTabbing = e.key === "Tab";
	};
	const clear = () => {
		isTabbing = false;
		delete el.dataset.tabFocus;
	};
	// A Tab counts for the next focus only, so a later programmatic focus never shows the ring.
	const onFocusIn = (e: FocusEvent) => {
		if (isTabbing && e.target === el) el.dataset.tabFocus = "";
		isTabbing = false;
	};
	doc.addEventListener("keydown", onKey, true);
	doc.addEventListener("pointerdown", clear, true);
	doc.addEventListener("focusin", onFocusIn);
	el.addEventListener("blur", clear);
	return () => {
		doc.removeEventListener("keydown", onKey, true);
		doc.removeEventListener("pointerdown", clear, true);
		doc.removeEventListener("focusin", onFocusIn);
		el.removeEventListener("blur", clear);
		clear();
	};
}
