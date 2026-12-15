import { createContext, useContext } from "react";
import type { PageText } from "./page-text";
import { percentOf, usePageWords } from "./page-text-layer";
import type { PageWord } from "./page-words";
import { rotatedRect } from "./rotated-renderer";
import { bookSpanOf, lineBoxes } from "./word-boxes";

/** A hit's book words, `end` past its last. */
type WordSpan = { start: number; end: number };

/** The search's hits, the words they matched, and which hit the reader stepped to. */
export type PageSearchHits = {
	spans: readonly WordSpan[];
	marks: readonly WordSpan[];
	current: number;
};

export const PageSearchHitsContext = createContext<PageSearchHits | null>(null);

const overlaps = (span: WordSpan, words: { start: number; end: number }) =>
	words.start < span.end && words.end >= span.start;

/** The hit whose matched words a page word holds; -1 for none and for unlinked words. */
function hitOf(word: PageWord, hits: Pick<PageSearchHits, "spans" | "marks">): number {
	const span = bookSpanOf(word);
	if (!span || !hits.marks.some((mark) => overlaps(mark, span))) return -1;
	return hits.spans.findIndex((hit) => overlaps(hit, span));
}

/** The boxes over a page's matched words, keyed by their hit's index. */
export function hitBoxesOf(
	words: readonly PageWord[],
	hits: Pick<PageSearchHits, "spans" | "marks">,
) {
	return lineBoxes(words, (word) => {
		const hit = hitOf(word, hits);
		return hit < 0 ? null : String(hit);
	});
}

function HitBoxes({ text, index, hits }: { text: PageText; index: number; hits: PageSearchHits }) {
	const words = usePageWords(text, index);
	const boxes = words ? hitBoxesOf(words, hits) : [];
	if (!boxes.length) return null;
	return (
		<div
			aria-hidden
			data-testid="page-search-hits"
			className="pointer-events-none absolute inset-0"
		>
			{boxes.map(({ rect, key }, i) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: a page's hit boxes have no other identity
					key={i}
					data-testid="page-search-hit"
					data-current={key === String(hits.current) || undefined}
					className="lf-page-search-hit absolute"
					style={percentOf(rotatedRect(rect, text.rotation))}
				/>
			))}
		</div>
	);
}

/** The search's hits on a page, over their words; nothing on a page whose words are not linked to them. */
export function PageSearchHitsLayer({ text, index }: { text: PageText; index: number }) {
	const hits = useContext(PageSearchHitsContext);
	return hits && <HitBoxes text={text} index={index} hits={hits} />;
}
