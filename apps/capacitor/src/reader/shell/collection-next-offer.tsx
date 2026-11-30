import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { formatSeriesNumber } from "@/components/collections/series-numbering";
import { type MissingSlot, missingSlotName } from "@/pages/library/ordered-collection";
import { bookKeys } from "@/services/db/hooks/query-keys";
import type { Book } from "@/services/db/schema";
import type { CollectionNext } from "./collection-next";

export function offerTitle({ collection, next }: CollectionNext): string {
	return next.kind === "book" ? `Next in ${collection.name}` : `End of ${collection.name}`;
}

/** The next book of the ordered collection the book was read in, or that collection's end. */
export const OfferBody: React.FC<{ offer: CollectionNext }> = ({ offer }) => {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const { collection, next, others, switchTo } = offer;
	const read = (book: Book) => {
		qc.setQueryData(bookKeys.detail(book.id), book);
		void navigate({
			to: "/tabs/reader/$id",
			params: { id: book.id },
			search: { collection: collection.collectionId },
			replace: true,
		});
	};
	const openCollection = () =>
		void navigate({
			to: "/tabs/library/collections/$id",
			params: { id: collection.collectionId },
		});
	return (
		<div className="flex flex-col gap-2" data-testid="collection-next">
			<p className="m-0 text-muted-foreground text-xs">{offerTitle(offer)}</p>
			{next.skipped.length > 0 && (
				<p className="m-0 text-sm" data-testid="collection-next-missing">
					{missingSentence(next.skipped)}
				</p>
			)}
			{next.kind === "book" ? (
				<>
					<p className="m-0 font-medium">
						{next.slot.index !== null && (
							<span className="text-muted-foreground tabular-nums">
								{`${formatSeriesNumber(next.slot.index)} `}
							</span>
						)}
						{next.slot.row.book.title}
					</p>
					<Button className="self-start" onClick={() => read(next.slot.row.book)}>
						{next.skipped.length > 0 ? "Read the next one here" : "Read next"}
					</Button>
				</>
			) : (
				<>
					<p className="m-0 text-sm">{`That was the last book in ${collection.name}.`}</p>
					<Button variant="outline" className="self-start" onClick={openCollection}>
						Open collection
					</Button>
				</>
			)}
			{others.length > 0 && (
				<div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
					<span>Also in</span>
					{others.map((other) => (
						<FilterChip
							key={other.collectionId}
							selected={false}
							action
							aria-label={`Next in ${other.name}`}
							onClick={() => switchTo(other.collectionId)}
						>
							{other.name}
						</FilterChip>
					))}
				</div>
			)}
		</div>
	);
};

const SHOWN_MISSING = 2;

function missingSentence(skipped: readonly MissingSlot[]): string {
	const names = skipped.slice(0, SHOWN_MISSING).map(missingSlotName);
	const more = skipped.length - names.length;
	const list = more > 0 ? `${names.join(", ")} and ${more} more` : names.join(" and ");
	return `${list} ${skipped.length === 1 ? "is" : "are"} not in your library.`;
}
