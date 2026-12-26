import { useQuery } from "@tanstack/react-query";
import { type TextPlace, textPlace, textPlaceKey } from "@/services/search/text-place";
import { formatCount } from "@/utils/format-number";
import { formatPercent } from "@/utils/format-percent";

const PLACE_GC_MS = 5 * 60_000;

/** A text hit's book, its chapter and how far into the book once its word is known; "+n more passages" at once. */
export function TextHitPlace({
	bookId,
	char,
	more,
	book,
}: {
	bookId: string;
	char: number;
	more?: number;
	book?: string | null;
}) {
	const { data } = useQuery({
		queryKey: textPlaceKey(bookId, char),
		queryFn: () => textPlace(bookId, char),
		gcTime: PLACE_GC_MS,
	});
	const place = textHitPlaceLine(data ?? null, more);
	if (!book) return <span className="min-w-0 truncate">{place || " "}</span>;
	// The place gets its room first: a long title must not push the chapter and "+n" out of a narrow row.
	return (
		<>
			<span className="min-w-0 truncate">{book}</span>
			{place && <span className="max-w-[65%] shrink-0 truncate ps-1">· {place}</span>}
		</>
	);
}

export function textHitPlaceLine(place: TextPlace | null, more?: number): string {
	const parts = (place ? [place.chapter, formatPercent(place.share)] : []).filter(
		(part): part is string => !!part,
	);
	if (more) parts.push(`+${formatCount(more)} more ${more === 1 ? "passage" : "passages"}`);
	return parts.join(" · ");
}
