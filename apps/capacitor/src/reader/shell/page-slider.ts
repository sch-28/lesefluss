/** Pages a Page Up or Down on the slider moves, a tenth of the book at least one page. */
const bigStep = (pageCount: number) => Math.max(1, Math.round(pageCount / 10));

/** Where a key on the page slider goes (page indexes): arrows one page or past the shown `spread`,
 * Page Up and Down a tenth, Home and End the ends. Right to left, Left goes on. */
export function pageSliderTarget(
	key: string,
	page: number,
	pageCount: number,
	isRtl = false,
	spread: readonly number[] | null = null,
): number | null {
	const mirrored = { ArrowLeft: "ArrowRight", ArrowRight: "ArrowLeft" }[key];
	const pressed = isRtl && mirrored ? mirrored : key;
	const last = Math.max(0, pageCount - 1);
	const clamp = (to: number) => Math.min(last, Math.max(0, to));
	switch (pressed) {
		case "ArrowRight":
		case "ArrowUp":
			return clamp((spread ? Math.max(...spread) : page) + 1);
		case "ArrowLeft":
		case "ArrowDown":
			return clamp((spread ? Math.min(...spread) : page) - 1);
		case "PageDown":
			return clamp(page + bigStep(pageCount));
		case "PageUp":
			return clamp(page - bigStep(pageCount));
		case "Home":
			return 0;
		case "End":
			return last;
		default:
			return null;
	}
}

/** The page under a point `fraction` of the way along the track, from where it fills. */
export const pageAtFraction = (fraction: number, pageCount: number) =>
	Math.min(pageCount - 1, Math.max(0, Math.floor(fraction * pageCount)));

/** The track's fill for a page: the last page fills it. */
export const pagePercent = (page: number, pageCount: number) =>
	pageCount > 0 ? ((page + 1) / pageCount) * 100 : 0;

export type GoToPage = { page: number } | { error: string } | null;

/** A typed page number as a page index, an error naming the pages there are, or null while empty. */
export function parsePageNumber(text: string, pageCount: number): GoToPage {
	const typed = text.trim();
	if (typed === "") return null;
	const number = Number(typed);
	if (!Number.isInteger(number) || number < 1 || number > pageCount)
		return {
			error:
				pageCount === 1 ? "This book has only page 1" : `This book has pages 1 to ${pageCount}`,
		};
	return { page: number - 1 };
}
