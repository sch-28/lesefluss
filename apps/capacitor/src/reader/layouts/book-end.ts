/**
 * The page after a paged book's last one. A turn on from the last page opens it once it has
 * content, a turn back closes it, and it holds no position: no turn while it is open reaches
 * the sink.
 */
export function endPage(doc: Document) {
	const el = doc.createElement("div");
	el.className = "lf-pages-end";
	el.hidden = true;
	// An offer that goes away while open would leave an empty page over the last one.
	new MutationObserver(() => {
		if (el.childElementCount === 0) el.hidden = true;
	}).observe(el, { childList: true });
	return {
		el,
		isOpen: () => !el.hidden,
		openIfFilled() {
			if (el.childElementCount > 0) el.hidden = false;
		},
		close() {
			el.hidden = true;
		},
	};
}
