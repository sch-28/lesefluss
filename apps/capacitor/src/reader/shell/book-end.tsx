import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { ChevronLeft } from "lucide-react";
import type React from "react";
import { useRef } from "react";
import { CARD } from "@/components/card";
import type { BookFinish } from "./book-finish";
import type { CollectionNext } from "./collection-next";
import { OfferBody, offerTitle } from "./collection-next-offer";

/** What the end of a book offers: Mark as finished, and the next book of its ordered collection. */
export type BookEnd = { finish: BookFinish; offer: CollectionNext | null };

/** The end as a block after the last line of the text or the strip's last image: it covers nothing. */
export function BookEndBlock({ end }: { end: BookEnd }) {
	return (
		<div className="flex justify-center px-4 pt-6 pb-12">
			<section
				aria-label={endTitle(end)}
				className={cn(CARD, "flex w-full max-w-sm flex-col gap-4")}
				data-testid="book-end"
			>
				<EndBody end={end} />
			</section>
		</div>
	);
}

type PageProps = { end: BookEnd; onBack: () => void };

/** The end on the text's page after its last one; the page layout turns to it and back. */
export function BookEndTextPage({ end, onBack }: PageProps) {
	return (
		<section
			aria-label={endTitle(end)}
			className="flex flex-1 flex-col items-center justify-center gap-6 p-6"
			data-testid="book-end-page"
		>
			<EndPageBody end={end} onBack={onBack} />
		</section>
	);
}

/** The end as the page after a page book's last page. */
export function BookEndPage({ end, onBack }: PageProps) {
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
			aria-label={endTitle(end)}
			className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-background p-6"
			data-testid="book-end-page"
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
			<EndPageBody end={end} onBack={back} />
		</section>
	);
}

const EndPageBody: React.FC<PageProps> = ({ end, onBack }) => (
	<>
		<div className="flex w-full max-w-sm flex-col gap-6">
			<EndBody end={end} />
		</div>
		<Button variant="ghost" onClick={onBack}>
			<ChevronLeft />
			Back to the last page
		</Button>
	</>
);

const EndBody: React.FC<{ end: BookEnd }> = ({ end: { finish, offer } }) => (
	<>
		<div className="flex flex-col gap-2" data-testid="book-end-finish">
			<p className="m-0 text-muted-foreground text-xs">
				{finish.isFinished ? "Finished" : "End of the book"}
			</p>
			<Button
				variant="outline"
				className="self-start"
				onClick={() => finish.set(!finish.isFinished)}
			>
				{finish.isFinished ? "Mark as not finished" : "Mark as finished"}
			</Button>
		</div>
		{offer && <OfferBody offer={offer} />}
	</>
);

const endTitle = ({ offer }: BookEnd) => (offer ? offerTitle(offer) : "End of the book");

const SWIPE_PX = 40;
