import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import { useBookActions } from "@/pages/library/book-actions/use-book-actions";
import { useReaderWindow } from "@/pages/reader/use-reader-window";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { queryClient } from "@/services/query-client";
import { ReaderCollectionContext, readerCollectionParam } from "@/services/reader-collection";

type Shell = typeof import("@/reader/shell/reader-shell").default;
let loadedShell: Shell | null = null;
const loadShell = () =>
	import("@/reader/shell/reader-shell").then((module) => {
		loadedShell = module.default;
		return module;
	});
const LazyShell = lazy(loadShell);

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
	// Warm book + content + word-index queries before the reader mounts so the
	// component renders against a populated React Query cache. Router preloads
	// on hover/touchstart (defaultPreload: "intent"), so the prefetches run
	// ahead of route activation. A page book has no text, so its content is
	// never fetched; an uncached row is read first to tell.
	// The shell's code is awaited too: a first open then paints the reader's own
	// opening header at once instead of an empty Suspense frame (LESE-370).
	loader: async ({ params }) => {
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
		if (!loadedShell) await loadShell();
	},
	component: ReaderRoute,
});

function ReaderRoute() {
	const { id } = Route.useParams();
	const { mode, collection } = Route.useSearch();
	useReaderWindow();
	// Keyed: a serial chapter switch must not reuse the previous chapter's session.
	return (
		<ReaderCollectionContext.Provider value={collection}>
			<ReaderBody key={id} id={id} isRsvpStart={mode === "rsvp"} />
		</ReaderCollectionContext.Provider>
	);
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

function ReaderBody({ id, isRsvpStart }: { id: string; isRsvpStart: boolean }) {
	const bookActions = useBookActions({ surface: "reader" });
	const ReaderShell = loadedShell ?? LazyShell;
	return (
		<ManageBookContext.Provider value={bookActions.open}>
			<Suspense fallback={<div className="min-h-screen bg-background" />}>
				<ReaderShell id={id} isRsvpStart={isRsvpStart} />
				<ClearModeOnCommit isRsvpStart={isRsvpStart} />
			</Suspense>
			{bookActions.overlays}
		</ManageBookContext.Provider>
	);
}
