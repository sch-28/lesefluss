import { BOLD, type Canonical, ITALIC, MONO, SMALL_CAPS, SUB, SUP } from "./canonical";

function styleFor(flags: number): string {
	const css: string[] = [];
	if (flags & ITALIC) css.push("font-style:italic");
	if (flags & BOLD) css.push("font-weight:700");
	if (flags & SMALL_CAPS) css.push("font-variant-caps:small-caps");
	if (flags & SUP) css.push("vertical-align:super;font-size:0.75em");
	if (flags & SUB) css.push("vertical-align:sub;font-size:0.75em");
	if (flags & MONO) css.push("font-family:monospace");
	return css.join(";");
}

/** Renders the canonical text the way the new reader would: blocks, headings, line breaks, style runs, images. */
export function renderCanonical(doc: Document, c: Canonical): HTMLElement {
	const root = doc.createElement("article");
	root.style.whiteSpace = "pre-wrap";
	let run = 0;
	let image = 0;
	let heading = 0;
	const flagsAt = (i: number) => {
		while (run < c.runs.length && c.runs[run].end <= i) run++;
		const r = c.runs[run];
		return r && r.start <= i ? r.flags : 0;
	};
	let start = 0;
	while (start <= c.text.length) {
		const sep = c.text.indexOf("\n\n", start);
		const end = sep === -1 ? c.text.length : sep;
		while (image < c.images.length && c.images[image].char <= start) {
			const img = doc.createElement("img");
			img.src = c.images[image].src;
			img.alt = c.images[image].alt;
			img.style.maxWidth = "100%";
			root.append(img);
			image++;
		}
		while (heading < c.headings.length && c.headings[heading].char < start) heading++;
		const h = c.headings[heading]?.char === start ? c.headings[heading] : null;
		const block = doc.createElement(h ? `h${h.level}` : "p");
		let i = start;
		while (i < end) {
			if (c.text[i] === "\n") {
				block.append(doc.createElement("br"));
				i++;
				continue;
			}
			const flags = flagsAt(i);
			let j = i + 1;
			while (j < end && flagsAt(j) === flags && c.text[j] !== "\n") j++;
			const piece = c.text.slice(i, j);
			if (flags) {
				const span = doc.createElement("span");
				span.setAttribute("style", styleFor(flags));
				span.textContent = piece;
				block.append(span);
			} else {
				block.append(piece);
			}
			i = j;
		}
		if (end > start) root.append(block);
		if (sep === -1) break;
		start = sep + 2;
	}
	for (; image < c.images.length; image++) {
		const img = doc.createElement("img");
		img.src = c.images[image].src;
		img.alt = c.images[image].alt;
		root.append(img);
	}
	return root;
}
