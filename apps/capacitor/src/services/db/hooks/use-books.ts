import type { PageOptions } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "../../../components/toast";
import type { PickedFileOptions, StagedImport } from "../../book-import";
import {
	parseBookFromClipboard,
	parseBookFromFile,
	parseBookFromText,
	parseBookFromUrl,
	parsePickedFile,
	removeBook,
} from "../../book-import";
import type { PickedFile } from "../../book-import/sources/file-picker";
import { importSerialFromUrl, normalizeSeriesUrl } from "../../serial-scrapers";
import { scheduleSyncPush } from "../../sync";
import { queries } from "../queries";
import { setPageOptions } from "../queries/page-books";
import type { Book, Series } from "../schema";
import { withoutBeingDeleted } from "./books-being-deleted";
import {
	bookImportMutationKey,
	bookKeys,
	glossaryKeys,
	serialImportMutationKey,
	serialKeys,
	statsKeys,
	syncKeys,
} from "./query-keys";

// ─── Queries ─────────────────────────────────────────────────────────────────

/**
 * All books list + their cover images, fetched in parallel.
 *
 * Returns `{ books: Book[], covers: Map<string, string> }`.
 * Combined into one hook because they're always rendered together in the
 * library grid - avoids two separate loading states.
 */
function useBooks({ enabled = true }: { enabled?: boolean } = {}) {
	return useQuery({
		queryKey: bookKeys.all,
		enabled,
		queryFn: async () => {
			const [books, covers] = await Promise.all([queries.getBooks(), queries.getBookCovers()]);
			return { books: withoutBeingDeleted(books), covers };
		},
	});
}

/**
 * Single book metadata by id.
 * Enabled only when `id` is non-empty.
 */
function useBook(id: string) {
	return useQuery({
		queryKey: bookKeys.detail(id),
		queryFn: () => queries.getBook(id),
		enabled: !!id,
	});
}

/**
 * Book content (large text, cover base64, chapters JSON) by id.
 * Kept in a separate query from metadata so the heavy content blob is only
 * loaded when entering the reader - not when rendering the library grid.
 * Enabled only when `id` is non-empty.
 */
function useBookContent(id: string) {
	return useQuery({
		queryKey: bookKeys.content(id),
		queryFn: () => queries.getBookContent(id),
		enabled: !!id,
	});
}

/** The cover one book shows, without the library's covers map. Under `covers`, so a cover change refreshes it. */
function useBookCover(id: string) {
	return useQuery({
		queryKey: bookKeys.cover(id),
		queryFn: () => queries.getBookDisplayCover(id),
		enabled: !!id,
	});
}

/** The cover the book's file brought, whatever the reader picked. */
function useBookFileCover(id: string) {
	return useQuery({
		queryKey: bookKeys.fileCover(id),
		queryFn: () => queries.getStoredCover({ table: "book", id }),
		enabled: !!id,
	});
}

/** The reader's picked cover, null when none is picked. */
function useBookCustomCover(id: string) {
	return useQuery({
		queryKey: bookKeys.customCover(id),
		queryFn: () => queries.getBookCustomCover(id),
		enabled: !!id,
	});
}

function useStoredChapters(id: string, { enabled = true }: { enabled?: boolean } = {}) {
	return useQuery({
		queryKey: bookKeys.chapters(id),
		queryFn: () => queries.getBookChapters(id),
		enabled: !!id && enabled,
	});
}

/** catalogId → local book id for the whole library, in one query. */
function useLibraryCatalogIds() {
	return useQuery({
		queryKey: bookKeys.catalogIds,
		queryFn: () => queries.getLibraryCatalogIds(),
	});
}

/**
 * Deserialized WordIndex for a book (ADR-0002 canonical position lookup).
 * Returns null while loading or when the book has no content yet (pending
 * chapter, fresh import before backfill commit). Cached per bookId.
 */
function useBookWordIndex(id: string, { enabled = true }: { enabled?: boolean } = {}) {
	return useQuery({
		queryKey: bookKeys.wordIndex(id),
		queryFn: () => queries.loadBookWordIndex(id),
		enabled: !!id && enabled,
		staleTime: Number.POSITIVE_INFINITY,
	});
}

/** Body image metadata (key, size, line-art flag) for a book; bytes load per figure. */
function useBookImages(id: string) {
	return useQuery({
		queryKey: bookKeys.images(id),
		queryFn: () => queries.getBookImages(id),
		enabled: !!id,
		staleTime: Number.POSITIVE_INFINITY,
	});
}

// ─── Mutations ───────────────────────────────────────────────────────────────

/**
 * Shared plumbing for every import mutation: one mutation key, so the library
 * can show a global progress bar while any import is in flight.
 *
 * Deliberately no invalidation of its own. A book import PARSES here and is
 * written later by the staging provider, which invalidates when the write
 * actually happens; the one import that still writes directly (serials) passes
 * its own `onSuccess`.
 */
function useBookImportMutation<TVars = void, TResult = StagedImport>(
	mutationFn: (vars: TVars) => Promise<TResult>,
	options?: { onSuccess: () => void; mutationKey?: readonly unknown[] },
) {
	return useMutation({
		mutationKey: options?.mutationKey ?? bookImportMutationKey,
		mutationFn,
		onSuccess: options?.onSuccess,
	});
}

/**
 * Parse a file from the picker. Nothing is written: the caller stages the
 * result for confirmation. `onProgress` is plumbed through so the caller can
 * drive a progress bar during EPUB spine processing.
 * `parseBookFromFile` throws `Error("CANCELLED")` on picker dismissal or an
 * aborted `signal`, which callers treat as a silent no-op.
 */
function useImportBook() {
	return useBookImportMutation((options: PickedFileOptions) => parseBookFromFile(options));
}

/**
 * Import from the system clipboard. Throws `Error("EMPTY")` when the
 * clipboard has no usable text — callers surface this as a toast.
 */
function useImportBookFromClipboard() {
	return useBookImportMutation(() => parseBookFromClipboard());
}

/**
 * Import from a URL (fetched via the catalog proxy + extracted with
 * Readability). See `sources/url.ts` for the error contract.
 */
function useImportBookFromUrl() {
	return useBookImportMutation(({ url }: { url: string }) => parseBookFromUrl(url));
}

/**
 * Import a serial/web-novel from any URL within the series. Inserts a series
 * row plus N pending chapter rows; chapters fetch lazily on reader open.
 *
 * Invalidates the serial subtree on top of the default book invalidations so
 * the library's series cards and chapter-count badges refresh immediately —
 * no app reload needed.
 *
 * Throws `Error("NO_SCRAPER")` for non-serial URLs (caller should branch on
 * `isSerialUrl` first to avoid this).
 */
function useImportSerialFromUrl(scopeUrl?: string) {
	const qc = useQueryClient();
	return useBookImportMutation<{ url: string }, Series>(({ url }) => importSerialFromUrl(url), {
		// Scoped per series so every entry point for it can see the import in flight.
		mutationKey: scopeUrl ? serialImportMutationKey(normalizeSeriesUrl(scopeUrl)) : undefined,
		// Serials write on success, so this is where their rows appear.
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: bookKeys.covers });
			qc.invalidateQueries({ queryKey: serialKeys.all });
			scheduleSyncPush();
		},
	});
}

/**
 * Import from a plain-text string (e.g. share-intent plain text).
 */
function useImportBookFromText() {
	return useBookImportMutation(({ text, hint }: { text: string; hint?: { title?: string } }) =>
		parseBookFromText(text, hint),
	);
}

/** Import a file another app shared or opened with the app, with the picker's limits. */
function useImportSharedFile() {
	return useBookImportMutation((file: PickedFile) => parsePickedFile(file));
}

/**
 * Save reader-edited metadata for a book.
 *
 * Usage:
 *   const updateBook = queryHooks.useUpdateBook();
 *   updateBook.mutate({ id, values: { title: "Morning Star" } });
 *
 * The write lands in SQLite whether or not an account exists; `scheduleSyncPush`
 * is a no-op when signed out, and the row's `updated_at` carries the edit to the
 * server whenever one appears.
 */
function useUpdateBook() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, values }: { id: string; values: Partial<Omit<Book, "id">> }) =>
			queries.updateBook(id, values),
		onSuccess: (_data, { id, values }) => {
			qc.invalidateQueries({ queryKey: bookKeys.detail(id) });
			qc.invalidateQueries({ queryKey: bookKeys.all });
			// Currently reading is the Reading shelf.
			if (values.status !== undefined) qc.invalidateQueries({ queryKey: statsKeys.all });
			scheduleSyncPush();
		},
		onError: () => toast.error("Couldn't save your changes"),
	});
}

/** A page book's synced page options; never its position. */
function useSetPageOptions() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, options }: { id: string; options: PageOptions }) =>
			setPageOptions(id, options),
		onSuccess: (_data, { id }) => {
			qc.invalidateQueries({ queryKey: bookKeys.detail(id), exact: true });
			scheduleSyncPush();
		},
		onError: () => toast.error("Couldn't save your changes"),
	});
}

/** The cover the reader picked for a book, or null to show the file's again. Synced. */
function useSetBookCustomCover() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, image }: { id: string; image: string | null }) =>
			queries.setBookCustomCover(id, image),
		onSuccess: (_data, { id }) => {
			qc.invalidateQueries({ queryKey: bookKeys.detail(id), exact: true });
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: bookKeys.covers });
			scheduleSyncPush();
		},
		onError: () => toast.error("Couldn't change the cover"),
	});
}

/** Reset a book to its first word and Automatic status, off Currently reading. */
function useResetBookProgress() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => queries.resetBookProgress(id),
		onSuccess: (_data, id) => {
			qc.invalidateQueries({ queryKey: bookKeys.detail(id), exact: true });
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: statsKeys.all });
			scheduleSyncPush();
		},
		onError: () => toast.error("Couldn't reset your progress"),
	});
}

/** Mark as finished / Mark as not finished; each undoes the other. */
function useSetBookFinished() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async ({ id, isFinished }: { id: string; isFinished: boolean }) => {
			if (isFinished) await queries.markBookFinished(id);
			else await queries.markBookNotFinished(id);
		},
		onSuccess: (_data, { id }) => {
			qc.invalidateQueries({ queryKey: bookKeys.detail(id), exact: true });
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: statsKeys.all });
			scheduleSyncPush();
		},
		onError: () => toast.error("Couldn't save your changes"),
	});
}

/**
 * Delete a book (disk file + both DB rows).
 *
 * Usage:
 *   const deleteBook = queryHooks.useDeleteBook();
 *   deleteBook.mutate(book);
 *
 * On success, removes the specific detail + content entries from the cache and
 * invalidates the list so the library grid re-renders without the deleted book.
 */
function useDeleteBook() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (book: Pick<Book, "id" | "filePath" | "title">) => removeBook(book),
		onSuccess: (_data, book) => {
			qc.removeQueries({ queryKey: bookKeys.detail(book.id) });
			qc.removeQueries({ queryKey: bookKeys.content(book.id) });
			qc.invalidateQueries({ queryKey: bookKeys.all });
			qc.invalidateQueries({ queryKey: bookKeys.covers });
			qc.invalidateQueries({ queryKey: statsKeys.all });
			// `deleteBook` also removes the book's glossary entries, and those live
			// under a separate key root that `bookKeys.all` does not reach.
			qc.invalidateQueries({ queryKey: glossaryKeys.all });
			// A deleted book leaves the not-backed-up list.
			qc.invalidateQueries({ queryKey: syncKeys.cloudStorage });
			scheduleSyncPush();
			toast.success(`Removed "${book.title}"`);
		},
		onError: () => toast.error("Failed to remove book"),
	});
}

// ─── Exported object ─────────────────────────────────────────────────────────

export const bookHooks = {
	useBooks,
	useBook,
	useBookContent,
	useBookCover,
	useBookFileCover,
	useBookCustomCover,
	useStoredChapters,
	useBookImages,
	useBookWordIndex,
	useLibraryCatalogIds,
	useImportBook,
	useImportBookFromClipboard,
	useImportBookFromUrl,
	useImportSerialFromUrl,
	useImportBookFromText,
	useImportSharedFile,
	useUpdateBook,
	useSetPageOptions,
	useSetBookCustomCover,
	useDeleteBook,
	useResetBookProgress,
	useSetBookFinished,
};
