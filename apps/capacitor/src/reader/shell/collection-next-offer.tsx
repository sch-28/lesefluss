import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, X } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { CARD } from "@/components/card";
import { formatSeriesNumber } from "@/components/collections/series-numbering";
import { type MissingSlot, missingSlotName } from "@/pages/library/ordered-collection";
import { bookKeys } from "@/services/db/hooks/query-keys";
import type { Book } from "@/services/db/schema";
import type { CollectionNext } from "./collection-next";

/** The offer as a card over the end of the text or the strip, until the reader hides it or moves away. */
export function CollectionNextCard({
	offer,
	isShown,
}: {
	offer: CollectionNext;
	isShown: boolean;
}) {
	const [isHidden, setHidden] = useState(false);
	useEffect(() => {
		if (!isShown) setHidden(false);
	}, [isShown]);
	if (!isShown || isHidden) return null;
	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--safe-bottom)+1rem)] z-30 flex justify-center px-4">
			<section
				aria-label={offerTitle(offer)}
				className={cn(CARD, "pointer-events-auto relative w-full max-w-sm pr-12 shadow-lg")}
				data-testid="collection-next"
			>
				<OfferBody offer={offer} />
				<IconButton
					aria-label="Hide"
					title="Hide"
					className="absolute top-1 right-1 text-muted-foreground"
					onClick={() => setHidden(true)}
				>
					<X />
				</IconButton>
			</section>
		</div>
	);
}

/** The offer as the page after a page book's last page. */
export function CollectionNextPage({
	offer,
	onBack,
}: {
	offer: CollectionNext;
	onBack: () => void;
}) {
	const downX = useRef<number | null>(null);
	const isLeft = useRef(false);
	// The page covers the page view, so it takes the view's gestures; nothing lies further on, so each turns back once.
	const back = () => {
		if (isLeft.current) return;
		isLeft.current = true;
		onBack();
	};
	return (
		<section
			aria-label={offerTitle(offer)}
			className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-background p-6"
			data-testid="collection-next-page"
			onClick={(e) => {
				if (e.target === e.currentTarget) back();
			}}
			onPointerDown={(e) => {
				downX.current = e.clientX;
			}}
			onPointerUp={(e) => {
				if (downX.current !== null && Math.abs(e.clientX - downX.current) >= SWIPE_PX) back();
				downX.current = null;
			}}
			onWheel={(e) => {
				if (e.deltaY < 0 || e.deltaX < 0) back();
			}}
		>
			<div className="flex w-full max-w-sm flex-col">
				<OfferBody offer={offer} />
			</div>
			<Button variant="ghost" onClick={back}>
				<ChevronLeft />
				Back to the last page
			</Button>
		</section>
	);
}

function offerTitle({ collection, next }: CollectionNext): string {
	return next.kind === "book" ? `Next in ${collection.name}` : `End of ${collection.name}`;
}

const OfferBody: React.FC<{ offer: CollectionNext }> = ({ offer }) => {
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
		<div className="flex flex-col gap-2">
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

const SWIPE_PX = 40;
const SHOWN_MISSING = 2;

function missingSentence(skipped: readonly MissingSlot[]): string {
	const names = skipped.slice(0, SHOWN_MISSING).map(missingSlotName);
	const more = skipped.length - names.length;
	const list = more > 0 ? `${names.join(", ")} and ${more} more` : names.join(" and ");
	return `${list} ${skipped.length === 1 ? "is" : "are"} not in your library.`;
}
