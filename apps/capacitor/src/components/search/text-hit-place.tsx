import { useQuery } from "@tanstack/react-query";
import { textPlace, textPlaceKey } from "@/services/search/text-place";

const PLACE_GC_MS = 5 * 60_000;

/** A text hit's chapter and how far into the book, once its word is known; "+n in this book" at once. */
export function TextHitPlace({
	bookId,
	char,
	more,
}: {
	bookId: string;
	char: number;
	more?: number;
}) {
	const { data } = useQuery({
		queryKey: textPlaceKey(bookId, char),
		queryFn: () => textPlace(bookId, char),
		gcTime: PLACE_GC_MS,
	});
	const parts = data ? [data.chapter, `${data.percent}%`].filter(Boolean) : [];
	if (more) parts.push(`+${more} in this book`);
	return <>{parts.join(" · ") || " "}</>;
}
