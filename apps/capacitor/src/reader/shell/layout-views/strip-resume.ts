import type { PageAnchor } from "@/services/reader-view";
import type { PositionController } from "../../position/types";
import type { PagePositions, PagesViewOptions } from "./page-positions";

/**
 * The unlinked page Scroll keeps beside the kept word (§17 C9e), which a seek returns to while that
 * word stays, and the way back to it from a browse that left it (C9h).
 */
export function stripResume(
	controller: PositionController,
	positions: PagePositions,
	current: () => number,
	{ onLocal = () => {}, resumeAt = null }: Omit<PagesViewOptions, "onShow" | "pastEnd">,
) {
	const isFigure = (page: number) => page < positions.pageCount && positions.startOf(page) === null;
	let resume = resumeAt && isFigure(resumeAt.page) ? resumeAt : null;
	let backTo: PageAnchor | null = null;
	const here = (word: number) => (isFigure(current()) ? { page: current(), word } : null);
	const stop = controller.onBrowse((event) => {
		if (event.kind === "enter") backTo = resume?.word === event.anchor ? resume : null;
		else if (event.how === "back") resume = backTo;
		else {
			resume = here(event.word);
			onLocal(resume);
		}
	});
	return {
		/** The kept page to show for the kept `word`, else null. */
		pageFor: (word: number) => (resume?.word === word ? resume.page : null),
		/**
		 * A rest outside a browse. One on text away from the kept word either saves that word (the
		 * resume lapses with it) or starts a browse a moment later, whose Back still returns here.
		 */
		rested(topWord: number | null) {
			if (controller.browseAnchor() !== null) return;
			const word = controller.kept().word;
			if (isFigure(current())) resume = here(word);
			else if (topWord === word) resume = null;
			onLocal(resume?.word === word ? resume : null);
		},
		stop,
	};
}
