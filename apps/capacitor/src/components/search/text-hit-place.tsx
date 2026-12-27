import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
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
	const parts = textHitPlaceParts(data ?? null, more);
	const slots = [
		// The title tells the books apart, so the place gives way first; "+n more" never truncates (M11).
		book && { key: "book", text: book, className: "min-w-8 truncate" },
		parts.place && {
			key: "place",
			text: parts.place,
			className: book ? "min-w-8 shrink-99999 truncate" : "min-w-0 truncate",
		},
		parts.more && { key: "more", text: parts.more, className: "shrink-0 whitespace-nowrap" },
	].filter((slot) => !!slot);
	if (slots.length === 0) return <span className="min-w-0 truncate"> </span>;
	return slots.map((slot, i) => (
		<Fragment key={slot.key}>
			{i > 0 && <span className="shrink-0 whitespace-pre">{" · "}</span>}
			<span className={slot.className}>{slot.text}</span>
		</Fragment>
	));
}

export function textHitPlaceParts(
	place: TextPlace | null,
	more?: number,
): { place: string; more: string | null } {
	const parts = (place ? [place.chapter, formatPercent(place.share)] : []).filter(
		(part): part is string => !!part,
	);
	return {
		place: parts.join(" · "),
		more: more ? `+${formatCount(more)} more ${more === 1 ? "passage" : "passages"}` : null,
	};
}
