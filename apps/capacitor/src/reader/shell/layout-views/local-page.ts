import type { PageAnchor } from "@/services/reader-view";
import type { PositionController } from "../../position/types";
import type { PagesViewOptions } from "./page-positions";

/**
 * The page a page view keeps on an unlinked page, beside the saved word (§17 C9e), and the way back
 * to it from a browse that left it (C9h).
 */
export function localPage(
	controller: PositionController,
	current: () => number,
	{ onLocal = () => {}, resumeAt = null }: Omit<PagesViewOptions, "onShow">,
) {
	let isOn = false;
	let resume = resumeAt;
	let backTo: PageAnchor | null = null;
	// Browsing keeps the page kept before it: a kill mid-browse reopens there, not on a page only browsed to.
	const keep = (page: PageAnchor | null) => controller.browseAnchor() === null && onLocal(page);
	const stop = controller.onBrowse((event) => {
		if (event.kind === "enter") backTo = isOn ? { page: current(), word: event.anchor } : null;
		else if (event.how === "back") resume = backTo;
		else onLocal(isOn ? { page: current(), word: event.word } : null);
	});
	return {
		isOn: () => isOn,
		/** The page to show for the kept `word`: the kept one while that word is unchanged, else null. */
		seek(word: number, pageCount: number): number | null {
			const page = resume?.word === word && resume.page < pageCount ? resume.page : null;
			isOn = page !== null;
			keep(isOn ? resume : null);
			resume = null;
			return page;
		},
		turned(page: number, isUnlinked: boolean) {
			isOn = isUnlinked;
			keep(isOn ? { page, word: controller.word() } : null);
		},
		/** A jump onto an unlinked page, which browses: the page is kept only once the reader reads there. */
		jumped() {
			isOn = true;
		},
		stop,
	};
}
