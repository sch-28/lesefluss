/**
 * Where a key on the progress slider takes the reader: arrows a percent of the
 * book, Page Up and Down a chapter, Home and End its ends; null for any other key.
 */
export function progressKeyTarget(
	key: string,
	word: number,
	total: number,
	chapterStarts: readonly number[],
): number | null {
	const last = Math.max(0, total - 1);
	const step = Math.max(1, Math.round(total / 100));
	const clamp = (to: number) => Math.min(last, Math.max(0, to));
	switch (key) {
		case "ArrowRight":
		case "ArrowUp":
			return clamp(word + step);
		case "ArrowLeft":
		case "ArrowDown":
			return clamp(word - step);
		case "Home":
			return 0;
		case "End":
			return last;
		case "PageDown":
			return clamp(chapterStarts.find((start) => start > word) ?? last);
		case "PageUp":
			return clamp([...chapterStarts].reverse().find((start) => start < word) ?? 0);
		default:
			return null;
	}
}
