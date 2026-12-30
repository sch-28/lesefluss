import { displayAuthor } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Check, ChevronLeft } from "lucide-react";
import type React from "react";
import { useRef } from "react";
import type { Book } from "@/services/db/schema";
import type { BookEndEdits } from "./book-end-edits";
import { EndRating } from "./book-end-rating";
import { EndStats } from "./book-end-stats";
import type { BookFinish } from "./book-finish";
import type { CollectionNext } from "./collection-next";
import { OfferBody, offerTitle } from "./collection-next-offer";
import { EndCover } from "./end-cover";

/** What the end of a book offers: a rating and note, Mark as finished, and the next book of its ordered collection. */
export type BookEnd = {
	book: Book;
	finish: BookFinish;
	edits: BookEndEdits;
	offer: CollectionNext | null;
};

/** The end as a block after the last line of the text or the strip's last image: it covers nothing. */
export function BookEndBlock({ end }: { end: BookEnd }) {
	return (
		<section
			aria-label={endTitle(end)}
			className="flex justify-center px-4 pt-12 pb-12"
			data-testid="book-end"
		>
			<EndBody end={end} />
		</section>
	);
}

type PageProps = { end: BookEnd; onBack: () => void };

/** The end on the text's page after its last one; the page layout turns to it and back. */
export function BookEndTextPage({ end, onBack }: PageProps) {
	return (
		<section
			aria-label={endTitle(end)}
			className="flex flex-1 flex-col items-center overflow-y-auto px-4 py-6"
			data-testid="book-end-page"
		>
			<EndPageBody end={end} onBack={onBack} />
		</section>
	);
}

/** A wheel turns back from the end page only once its content is scrolled to the top, or sideways. */
export function wheelsBack(deltaX: number, deltaY: number, scrollTop: number): boolean {
	if (Math.abs(deltaX) > Math.abs(deltaY)) return deltaX < 0;
	return deltaY < 0 && scrollTop <= 0;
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
			className="absolute inset-0 overflow-y-auto bg-background"
			data-testid="book-end-page"
			onPointerDown={(e) => {
				downX.current = e.clientX;
			}}
			onPointerUp={(e) => {
				if (downX.current !== null && Math.abs(e.clientX - downX.current) >= SWIPE_PX) back();
				downX.current = null;
			}}
			onWheel={(e) => {
				if (wheelsBack(e.deltaX, e.deltaY, e.currentTarget.scrollTop)) back();
			}}
		>
			<div className="relative flex min-h-full flex-col items-center px-4 py-6">
				{/* A tap beside the content turns back like a tap on a page margin; the Back button is the named way. */}
				<div aria-hidden className="absolute inset-0" onClick={back} />
				<EndPageBody end={end} onBack={back} />
			</div>
		</section>
	);
}

const EndPageBody: React.FC<PageProps> = ({ end, onBack }) => (
	<div className="relative my-auto flex w-full max-w-sm flex-col items-center gap-4">
		<EndBody end={end} />
		<Button variant="ghost" onClick={onBack}>
			<ChevronLeft />
			Back to the last page
		</Button>
	</div>
);

const EndBody: React.FC<{ end: BookEnd }> = ({ end: { book, finish, edits, offer } }) => {
	const author = book.author ? displayAuthor(book.author) : null;
	return (
		<div className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
			<div className="flex flex-col items-center gap-3">
				<p aria-hidden className="m-0 text-primary text-sm tracking-widest">
					✦ ✦ ✦
				</p>
				<EndCover book={book} size="lg" />
				{author && <p className="m-0 text-muted-foreground text-sm">{author}</p>}
				<h2 className="m-0 font-semibold text-2xl">
					{finish.isFinished ? "Finished" : "You reached the end"}
				</h2>
			</div>
			<EndStats book={book} />
			<EndRating edits={edits} />
			<div className="flex w-full flex-col items-center gap-2" data-testid="book-end-finish">
				<Button
					variant={finish.isFinished ? "outline" : "default"}
					className="w-full md:w-auto"
					onClick={() => finish.set(!finish.isFinished)}
				>
					{!finish.isFinished && <Check />}
					{finish.isFinished ? "Mark as not finished" : "Mark as finished"}
				</Button>
			</div>
			{offer && <OfferBody offer={offer} />}
		</div>
	);
};

const endTitle = ({ offer }: BookEnd) => (offer ? offerTitle(offer) : "End of the book");

const SWIPE_PX = 40;
