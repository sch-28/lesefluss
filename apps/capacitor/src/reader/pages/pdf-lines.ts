import { pageTextLines } from "@lesefluss/book-import/parsers/pdf";
import type { TokenizerVersion } from "@lesefluss/core";
import type { PDFPageProxy } from "pdfjs-dist";
import { wordsOf } from "@/services/page-maps/build";
import type { PageLine } from "./page-renderer";

/** A page's text lines with their box as fractions of the page's height, top first. */
export async function linesOfPage(page: PDFPageProxy): Promise<PageLine[]> {
	const viewport = page.getViewport({ scale: 1 });
	const lines = pageTextLines((await page.getTextContent()).items);
	return lines.map(({ y, height, text }) => {
		const baseline = viewport.convertToViewportPoint(0, y)[1] / viewport.height;
		return { top: Math.max(0, baseline - height / viewport.height), bottom: baseline, text };
	});
}

/** The line that holds the page's `nth` word, counted as the book counts words; null past the page's text. */
export function lineOfWord(
	lines: readonly PageLine[],
	nth: number,
	version: TokenizerVersion,
): PageLine | null {
	let joined = "";
	for (const line of lines) {
		// Joined as the import joins lines, so a word hyphenated across a break counts once.
		joined =
			joined.endsWith("-") && /^[a-z]/.test(line.text)
				? `${joined.slice(0, -1)}${line.text}`
				: `${joined} ${line.text}`;
		if (nth < wordsOf(joined.replace(/-$/, ""), version).length) return line;
	}
	return null;
}
