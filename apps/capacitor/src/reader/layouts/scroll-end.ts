import type { PositionView } from "../position/types";
import type { ScrollLayout } from "./scroll-layout";

/**
 * A block after a scrolled book's last line, for what follows the book; shown only while the
 * last section is in the DOM. The position sees the book end where its text stops scrolling:
 * scrolled into the block, it samples and measures as if at that end, so the block saves nothing.
 */
export function scrollEnd(layout: ScrollLayout | null, host: HTMLElement, sectionCount: number) {
	const viewport = host.querySelector<HTMLElement>(".lf-scroll");
	if (!layout || !viewport) return null;
	const el = viewport.ownerDocument.createElement("div");
	el.className = "lf-scroll-end";
	el.hidden = true;
	viewport.append(el);
	let lastMounted = false;
	let seeking = false;
	const show = () => {
		el.hidden = seeking || !lastMounted;
	};
	const stop = layout.onSectionsChange((mounted) => {
		lastMounted = mounted.at(-1)?.index === sectionCount - 1;
		show();
	});
	const textEnd = () => viewport.scrollHeight - el.offsetHeight - viewport.clientHeight;
	const past = () => Math.max(0, viewport.scrollTop - textEnd());
	const atEnd = () => viewport.scrollTop >= textEnd() - 1;
	return {
		el,
		atEnd,
		view: (base: PositionView): PositionView => ({
			...base,
			sample: () => layout.sample(viewport.getBoundingClientRect().top - past()),
			offsetOf(word) {
				const offset = base.offsetOf(word);
				return offset === null ? null : offset + past();
			},
			// Hidden, the block adds no room: a seek stops where the text ends.
			seek(kept) {
				seeking = true;
				show();
				try {
					return base.seek(kept);
				} finally {
					seeking = false;
					show();
				}
			},
			atEnd,
		}),
		destroy() {
			stop();
			el.remove();
		},
	};
}
