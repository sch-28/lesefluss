/**
 * An image holds its box before it decodes: its stored size's shape, or a
 * fixed 3:2 box without one. Only a decode to another shape, on the chunk on
 * screen, moves the text; a hidden chunk is measured when it is shown.
 */
function decodeMovesText(img: HTMLImageElement): boolean {
	const width = Number(img.getAttribute("width"));
	const height = Number(img.getAttribute("height"));
	if (!width || !height || !img.naturalWidth || !img.naturalHeight) return false;
	if (img.closest(".lf-chunk[hidden]")) return false;
	return img.naturalWidth * height !== img.naturalHeight * width;
}

/** One relayout a frame for the images in `view` whose decode moved the text; returns the stop. */
export function relayoutOnImageDecode(view: HTMLElement, relayout: () => void): () => void {
	let frame = 0;
	const onLoad = (event: Event) => {
		const img = event.target;
		if (frame || !(img instanceof HTMLImageElement) || !decodeMovesText(img)) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			relayout();
		});
	};
	view.addEventListener("load", onLoad, true);
	return () => {
		view.removeEventListener("load", onLoad, true);
		cancelAnimationFrame(frame);
	};
}
