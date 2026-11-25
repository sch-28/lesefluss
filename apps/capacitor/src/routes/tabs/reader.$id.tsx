import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import { useBookActions } from "@/pages/library/book-actions/use-book-actions";
import BookReader from "@/pages/reader";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { queryClient } from "@/services/query-client";
import { useBookReader } from "@/services/use-book-reader";

// Lazy so that, with the labs setting off, nothing of the new reader loads on the reading path.
const LabsReaderShell = lazy(() => import("@/reader/shell/labs-reader-shell"));

/**
 * `mode: "rsvp"` opens the book in RSVP whatever the default reader mode.
 * `view: "pages"` opens a PDF's original pages in the new reader; a dev build's
 * only way in until the Text/Pages switch (LESE-262.4).
 */
export type ReaderSearch = { mode?: "rsvp"; view?: "pages" };

export const Route = createFileRoute("/tabs/reader/$id")({
	validateSearch: (search: Record<string, unknown>): ReaderSearch => ({
		...(search.mode === "rsvp" ? { mode: "rsvp" as const } : {}),
		...(import.meta.env.DEV && search.view === "pages" ? { view: "pages" as const } : {}),
	}),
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
	const { mode, view } = Route.useSearch();
	const navigate = Route.useNavigate();
	const reader = useBookReader(id);
	// One-shot: a later back or reload onto this entry must not force RSVP again.
	useEffect(() => {
		if (mode) void navigate({ search: view ? { view } : {}, replace: true });
	}, [mode, view, navigate]);
	if (reader === null) return <div className="min-h-screen bg-background" />;
	if (reader === "new") {
		return (
			<LabsReader key={id} id={id} isRsvpStart={mode === "rsvp"} isPageView={view === "pages"} />
		);
	}
	// Keyed: a serial chapter switch must not reuse the previous chapter's
	// position refs, browse state or flushes.
	return <BookReader key={id} id={id} isRsvpStart={mode === "rsvp"} />;
}

function LabsReader({
	id,
	isRsvpStart,
	isPageView,
}: {
	id: string;
	isRsvpStart: boolean;
	isPageView: boolean;
}) {
	const bookActions = useBookActions({ surface: "reader" });
	return (
		<ManageBookContext.Provider value={bookActions.open}>
			<Suspense fallback={<div className="min-h-screen bg-background" />}>
				<LabsReaderShell id={id} isRsvpStart={isRsvpStart} isPageView={isPageView} />
			</Suspense>
			{bookActions.overlays}
		</ManageBookContext.Provider>
	);
}
