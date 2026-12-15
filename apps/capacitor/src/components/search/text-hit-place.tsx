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
	return <>{textHitPlaceLine(data ?? null, more, book) || " "}</>;
}

export function textHitPlaceLine(
	place: TextPlace | null,
	more?: number,
	book?: string | null,
): string {
	const parts = [book, ...(place ? [place.chapter, formatPercent(place.share)] : [])].filter(
		(part): part is string => !!part,
	);
	if (more) parts.push(`+${formatCount(more)} more ${more === 1 ? "passage" : "passages"}`);
	return parts.join(" · ");
}
