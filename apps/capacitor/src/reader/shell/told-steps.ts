import { toast } from "@/components/toast";
import { MARKS_SURFACE } from "../pages/marks/draw-surface";
import { STEP_TOAST } from "../pages/marks/mark-notices";
import type { MarksStore } from "../pages/marks/marks-store";

/** Whether at least a quarter of a page, or of the window, shows it: a mere edge hides what changed. */
const isOnScreen = (page: number) =>
	[...document.querySelectorAll(`[${MARKS_SURFACE}="${page}"]`)].some((element) => {
		const { top, bottom, height } = element.getBoundingClientRect();
		const seen = Math.min(bottom, window.innerHeight) - Math.max(top, 0);
		return seen >= Math.min(height, window.innerHeight) / 4;
	});

/** Undo and redo that name the page they changed when it is not in view: going there would move the position. */
export function toldSteps(
	{ undo, redo }: MarksStore,
	{ shown, isScroll }: { shown: readonly number[]; isScroll: boolean },
) {
	// A strip held for drawing still scrolls with two fingers, and its page does not follow.
	const isInView = (page: number) => (isScroll ? isOnScreen(page) : shown.includes(page));
	const telling = (step: () => number | null, what: string) => () => {
		const page = step();
		if (page !== null && !isInView(page))
			toast.info(`${what} on page ${page + 1}`, { id: STEP_TOAST });
	};
	return { undo: telling(undo, "Undone"), redo: telling(redo, "Redone") };
}
