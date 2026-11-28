import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import { useBookActions } from "@/pages/library/book-actions/use-book-actions";
import BookReader from "@/pages/reader";
import { useReaderWindow } from "@/pages/reader/use-reader-window";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { queryClient } from "@/services/query-client";
import { ReaderCollectionContext, readerCollectionParam } from "@/services/reader-collection";
import { useBookReader } from "@/services/use-book-reader";

// Lazy so that, with the labs setting off, nothing of the new reader loads on the reading path.
const LabsReaderShell = lazy(() => import("@/reader/shell/labs-reader-shell"));

/**
 * `mode: "rsvp"` opens the book in RSVP whatever the default reader mode;
 * `collection` is the ordered collection it was opened from, whose next book the end of the book offers.
 */
export type ReaderSearch = { mode?: "rsvp"; collection?: string };

export const Route = createFileRoute("/tabs/reader/$id")({
	validateSearch: (search: Record<string, unknown>): ReaderSearch => {
		const collection = readerCollectionParam(search.collection);
		return {
			...(search.mode === "rsvp" ? { mode: "rsvp" as const } : {}),
			...(collection ? { collection } : {}),
		};
	},
	// Warm book + content + word-index queries before BookReader mounts so the
	// component renders against a populated React Query cache. Router preloads
	// on hover/touchstart (defaultPreload: "intent"), so the prefetches run
	// ahead of route activation. A page book has no text, so its content is
	// never fetched; an uncached row is read first to tell.
	loader: ({ params }) => {
		const { id } = params;
		const detail = queryClient.prefetchQuery({
			queryKey: bookKeys.detail(id),
			queryFn: () => queries.getBook(id),
		});
		const prefetchText = () => {
			void queryClient.prefetchQuery({
				queryKey: bookKeys.content(id),
				queryFn: () => queries.getBookContent(id),
			});
			void queryClient.prefetchQuery({
				queryKey: bookKeys.wordIndex(id),
				queryFn: () => queries.loadBookWordIndex(id),
			});
		};
		const rowOf = () => queryClient.getQueryData<Book | null>(bookKeys.detail(id));
		const cached = rowOf();
		if (cached) {
			if (!isPageBook(cached)) prefetchText();
		} else
			void detail.then(() => {
				const row = rowOf();
				if (row && !isPageBook(row)) prefetchText();
			});
	},
	component: ReaderRoute,
});

function ReaderRoute() {
	const { id } = Route.useParams();
	const { mode, collection } = Route.useSearch();
	const navigate = Route.useNavigate();
	const reader = useBookReader(id);
	useReaderWindow();
	useEffect(() => {
		if (mode && reader !== null && reader !== "new") clearMode(navigate);
	}, [mode, reader, navigate]);
	if (reader === null) return <div className="min-h-screen bg-background" />;
	if (reader === "new") {
		return (
			<ReaderCollectionContext.Provider value={collection}>
				<LabsReader key={id} id={id} isRsvpStart={mode === "rsvp"} />
			</ReaderCollectionContext.Provider>
		);
	}
	// Keyed: a serial chapter switch must not reuse the previous chapter's
	// position refs, browse state or flushes.
	return <BookReader key={id} id={id} isRsvpStart={mode === "rsvp"} />;
}

// One-shot: a later back or reload onto this entry must not force RSVP again.
const clearMode = (navigate: ReturnType<typeof Route.useNavigate>) =>
	void navigate({ search: ({ collection }) => (collection ? { collection } : {}), replace: true });

/** Inside the shell's Suspense, so `mode` is cleared only once the lazy shell has latched it. */
function ClearModeOnCommit({ isRsvpStart }: { isRsvpStart: boolean }) {
	const navigate = Route.useNavigate();
	useEffect(() => {
		if (isRsvpStart) clearMode(navigate);
	}, [isRsvpStart, navigate]);
	return null;
}

function LabsReader({ id, isRsvpStart }: { id: string; isRsvpStart: boolean }) {
	const bookActions = useBookActions({ surface: "reader" });
	return (
		<ManageBookContext.Provider value={bookActions.open}>
			<Suspense fallback={<div className="min-h-screen bg-background" />}>
				<LabsReaderShell id={id} isRsvpStart={isRsvpStart} />
				<ClearModeOnCommit isRsvpStart={isRsvpStart} />
			</Suspense>
			{bookActions.overlays}
		</ManageBookContext.Provider>
	);
}
