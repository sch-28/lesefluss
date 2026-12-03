import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type React from "react";
import { CARD } from "@/components/card";
import { STAT_CAPTION } from "@/components/stat-tile";
import { missingSentence, type NextInOrder } from "@/pages/library/ordered-collection";
import { bookKeys } from "@/services/db/hooks/query-keys";
import type { Book } from "@/services/db/schema";
import type { CollectionNext } from "./collection-next";
import { EndCover } from "./end-cover";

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
		<div className="flex w-full flex-col items-center gap-4" data-testid="collection-next">
			<div className={cn(CARD, "flex w-full items-center gap-4 text-left")}>
				{next.kind === "book" && <EndCover book={next.slot.row.book} size="sm" />}
				<div className="flex min-w-0 flex-1 flex-col items-start gap-2">
					<p className={cn("m-0", STAT_CAPTION)}>{offerTitle(offer)}</p>
					{next.skipped.length > 0 && (
						<p className="m-0 text-sm" data-testid="collection-next-missing">
							{missingSentence(next.skipped)}
						</p>
					)}
					{next.kind === "book" ? (
						<>
							<p className="m-0 line-clamp-2 font-semibold">{next.slot.row.book.title}</p>
							<Button variant="outline" wrapLabel onClick={() => read(next.slot.row.book)}>
								{readLabel(next)}
								<ChevronRight data-icon="inline-end" />
							</Button>
						</>
					) : (
						<p className="m-0 text-sm">{`That was the last book in ${collection.name}.`}</p>
					)}
				</div>
			</div>
			{others.length > 0 && (
				<div className="flex flex-wrap items-center justify-center gap-2 text-muted-foreground text-xs">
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
			<Button variant="link" onClick={openCollection}>
				{collection.isSeries ? "Open the series" : "Open collection"}
				<ChevronRight data-icon="inline-end" />
			</Button>
		</div>
	);
};

function readLabel(next: Extract<NextInOrder, { kind: "book" }>): string {
	if (next.skipped.length > 0) return "Read the next one here";
	const { index } = next.slot;
	return index !== null ? `Continue with book ${index}` : "Read next";
}
