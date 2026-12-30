/**
 * `queryHooks` - react-query wrappers for all local DB operations.
 *
 * Same ergonomics as the `queries` object, but returns react-query
 * `UseQueryResult` / `UseMutationResult` instead of bare promises.
 *
 * Usage:
 *   import { queryHooks } from "../services/db/hooks";
 *
 *   // Reads
 *   const { data, isPending } = queryHooks.useBooks();
 *   const { data: book }      = queryHooks.useBook(id);
 *   const { data: content }   = queryHooks.useBookContent(id);
 *   const { data: settings }  = queryHooks.useSettings();
 *
 *   // Writes
 *   const importBook  = queryHooks.useImportBook();
 *   importBook.mutate({ onProgress: (pct) => setProgress(pct) });
 *
 *   const deleteBook  = queryHooks.useDeleteBook();
 *   deleteBook.mutate(book);
 *
 *   const saveSettings = queryHooks.useSaveSettings();
 *   saveSettings.mutate({ wpm: 400 });
 *
 * Query keys are re-exported for callers that need manual invalidation.
 */

import { bookmarkHooks } from "./use-bookmarks";
import { bookHooks } from "./use-books";
import { bulkBookHooks } from "./use-bulk-books";
import { collectionHooks } from "./use-collections";
import { connectorHooks } from "./use-connectors";
import { useCustomFontMutations, useCustomFonts } from "./use-custom-fonts";
import { useCustomThemeMutations, useCustomThemes } from "./use-custom-themes";
import { dangerZoneHooks } from "./use-danger-zone";
import {
	useDictionaries,
	useDictionaryImport,
	useLookupSources,
	useRemoveDictionary,
	useRestoreDictionary,
	useUpdateDictionary,
} from "./use-dictionaries";
import { glossaryHooks } from "./use-glossary";
import { highlightHooks } from "./use-highlights";
import { readingGoalHooks } from "./use-reading-goals";
import { readingSessionHooks } from "./use-reading-sessions";
import { useSavedMixes, useSavedMixMutations } from "./use-saved-mixes";
import { serialHooks } from "./use-serials";
import { seriesHooks } from "./use-series";
import { settingsHooks } from "./use-settings";
import { smartShelfHooks } from "./use-smart-shelves";
import { speedTestHooks } from "./use-speed-tests";
import { statsHooks } from "./use-stats";
import { wishlistHooks } from "./use-wishlist";

export {
	bookKeys,
	collectionKeys,
	glossaryKeys,
	readingSessionKeys,
	serialKeys,
	settingsKeys,
	statsKeys,
} from "./query-keys";

export const queryHooks = {
	// ── Books ──────────────────────────────────────────────────────────────
	/** All books list + cover images map, fetched in parallel. */
	useBooks: bookHooks.useBooks,

	/** Single book metadata. */
	useBook: bookHooks.useBook,

	/** Single book content (large text, cover base64, chapters). */
	useBookContent: bookHooks.useBookContent,
	/** One book's stored cover, for a screen without the library's covers map. */
	useBookCover: bookHooks.useBookCover,
	/** The cover from the book's file, ignoring a picked one: the cover a reset goes back to. */
	useBookFileCover: bookHooks.useBookFileCover,
	useBookCustomCover: bookHooks.useBookCustomCover,
	/** The stored chapters alone, for a view that never loads the text. */
	useStoredChapters: bookHooks.useStoredChapters,

	/** Deserialized WordIndex for the book (ADR-0002). */
	useBookWordIndex: bookHooks.useBookWordIndex,
	useBookImages: bookHooks.useBookImages,

	/** catalogId → local book id for every catalog book in the library. */
	useLibraryCatalogIds: bookHooks.useLibraryCatalogIds,

	/** Mutation: import a book from the file picker. */
	useImportBook: bookHooks.useImportBook,

	/** Mutation: import a book from the system clipboard. */
	useImportBookFromClipboard: bookHooks.useImportBookFromClipboard,

	/** Mutation: import a book from a URL (proxied + readability-extracted). */
	useImportBookFromUrl: bookHooks.useImportBookFromUrl,

	/** Mutation: import a serial/web-novel from a URL (creates series + pending chapters). */
	useImportSerialFromUrl: bookHooks.useImportSerialFromUrl,

	/** Mutation: import a book from a plain-text string (share intent). */
	useImportBookFromText: bookHooks.useImportBookFromText,

	/** Mutation: import a file handed to the app ("Open with" / share-sheet), with the picker's limits. */
	useImportSharedFile: bookHooks.useImportSharedFile,

	/** Mutation: save reader-edited book metadata. */
	useUpdateBook: bookHooks.useUpdateBook,
	useSetPageOptions: bookHooks.useSetPageOptions,
	/** Mutation: pick a book's cover, or `null` to go back to the file's. Syncs. */
	useSetBookCustomCover: bookHooks.useSetBookCustomCover,

	/** Mutation: delete a book (disk + DB). */
	useDeleteBook: bookHooks.useDeleteBook,
	useResetBookProgress: bookHooks.useResetBookProgress,
	/** Mutation: Mark as finished / Mark as not finished. */
	useSetBookFinished: bookHooks.useSetBookFinished,

	/** Delete, restatus, or retag many books, invalidating once at the end. */
	useBulkBookActions: bulkBookHooks.useBulkBookActions,

	// ── Settings ───────────────────────────────────────────────────────────
	/** The single RSVP settings row. */
	useSettings: settingsHooks.useSettings,

	/** Mutation: persist a settings patch to SQLite. */
	useSaveSettings: settingsHooks.useSaveSettings,

	/** The user's custom themes, without tombstones. */
	useCustomThemes,
	useCustomThemeMutations,
	useSavedMixes,
	useSavedMixMutations,

	/** Fonts the user added on this device, registered for the reader. */
	useCustomFonts,
	useCustomFontMutations,
	useDictionaries,
	useDictionaryImport,
	useLookupSources,
	useUpdateDictionary,
	useRemoveDictionary,
	useRestoreDictionary,

	// ── Highlights ─────────────────────────────────────────────────────────
	/** All highlights for a book, ordered by position. */
	useHighlights: highlightHooks.useHighlights,

	/** bookId → highlight count; load only while something shows it. */
	useHighlightCounts: highlightHooks.useHighlightCounts,

	/** Mutation: add a new highlight. */
	useAddHighlight: highlightHooks.useAddHighlight,

	/** Mutation: update highlight color/note. */
	useUpdateHighlight: highlightHooks.useUpdateHighlight,

	/** Mutation: delete a highlight. */
	useDeleteHighlight: highlightHooks.useDeleteHighlight,

	// ── Glossary ──────────────────────────────────────────────────────────
	/** Glossary entries visible from a book (book-scoped + global). */
	useGlossary: glossaryHooks.useGlossary,

	/** Mutation: add a glossary entry. */
	useAddGlossaryEntry: glossaryHooks.useAddGlossaryEntry,

	/** Mutation: update a glossary entry. */
	useUpdateGlossaryEntry: glossaryHooks.useUpdateGlossaryEntry,

	/** Mutation: delete a glossary entry. */
	useDeleteGlossaryEntry: glossaryHooks.useDeleteGlossaryEntry,

	// ── Serials ───────────────────────────────────────────────────────────
	/** Free-text search across every serial provider. */
	useSearchSerials: serialHooks.useSearchSerials,

	/** Popular/trending shelf across providers — drives the empty-search state. */
	usePopularSerials: serialHooks.usePopularSerials,

	/** One provider's search page by page (providers that support paging). */
	useSearchSerialPages: serialHooks.useSearchSerialPages,

	/** All series visible in the library (excludes tombstones). */
	useSeriesList: seriesHooks.useSeriesList,

	/** Single series row by id. */
	useSeries: seriesHooks.useSeries,

	/** Map<seriesId, chapterCount> in one query — drives every SeriesCard's badge. */
	useSeriesChapterCounts: seriesHooks.useSeriesChapterCounts,

	/** Map<seriesId, SeriesActivity>. Drives library filter+sort for series cards. */
	useSeriesActivity: seriesHooks.useSeriesActivity,

	/** Map<seriesId, SeriesChapterLength[]> in one query: the series cards' reading time. */
	useSeriesChapterLengths: seriesHooks.useSeriesChapterLengths,

	/** Mutation: soft-delete a series + tombstone all its chapter rows. */
	useDeleteSeries: seriesHooks.useDeleteSeries,

	/** Ordered chapter rows for a series (used by SeriesDetail chapter list). */
	useSeriesChapters: seriesHooks.useSeriesChapters,

	/**
	 * Fire-on-mount hook: polls the upstream TOC and inserts newly published
	 * chapters as `pending` rows. Returns `{ isSyncing }` for a subtle UI indicator.
	 */
	useChapterListSync: seriesHooks.useChapterListSync,

	/** A book's active goal and its plan (see services/stats/reading-goal.ts). */
	useReadingGoalPlan: readingGoalHooks.useReadingGoalPlan,
	useActiveGoalPlans: readingGoalHooks.useActiveGoalPlans,
	useLastReadBookId: readingGoalHooks.useLastReadBookId,
	useCreateReadingGoal: readingGoalHooks.useCreateReadingGoal,
	/** Mode switch or new target date / daily percent. */
	useReplanReadingGoal: readingGoalHooks.useReplanReadingGoal,
	useSetGoalReminder: readingGoalHooks.useSetGoalReminder,
	useDeleteReadingGoal: readingGoalHooks.useDeleteReadingGoal,
	useRestoreReadingGoal: readingGoalHooks.useRestoreReadingGoal,

	// ── Collections ───────────────────────────────────────────────────────
	useCollections: collectionHooks.useCollections,
	useCollectionBookIds: collectionHooks.useCollectionBookIds,
	useCollectionIdsForBook: collectionHooks.useCollectionIdsForBook,
	useCollectionMemberships: collectionHooks.useCollectionMemberships,
	useMembershipDetails: collectionHooks.useMembershipDetails,
	/** Book id → its series collections with #N, in sidebar order. */
	useSeriesMemberships: collectionHooks.useSeriesMemberships,
	useCollectionMembers: collectionHooks.useCollectionMembers,
	useCollectionEntries: collectionHooks.useCollectionEntries,
	useRemoveFromCollection: collectionHooks.useRemoveFromCollection,
	useRestoreBooksToCollection: collectionHooks.useRestoreBooksToCollection,
	/** Mutation: books into a collection or a new series, with their #N. */
	useAddNumberedBooks: collectionHooks.useAddNumberedBooks,
	useCreateCollection: collectionHooks.useCreateCollection,
	/** Mutation: the collection page's create, with its picked books. */
	useCreateCollectionWithBooks: collectionHooks.useCreateCollectionWithBooks,
	/** Mutation: the collection page's save (name, order, members). */
	useEditCollection: collectionHooks.useEditCollection,
	useRenameCollection: collectionHooks.useRenameCollection,
	useSetCollectionView: collectionHooks.useSetCollectionView,
	useSetCollectionDisplay: collectionHooks.useSetCollectionDisplay,
	useImportReadingList: collectionHooks.useImportReadingList,
	useMoveCollection: collectionHooks.useMoveCollection,
	useDeleteCollection: collectionHooks.useDeleteCollection,
	useAddBooksToCollection: collectionHooks.useAddBooksToCollection,
	useRemoveBooksFromCollection: collectionHooks.useRemoveBooksFromCollection,
	/** Mutation: an ordered collection's new #N, one write per changed row. */
	useReorderCollection: collectionHooks.useReorderCollection,
	useSeriesMembershipForBook: collectionHooks.useSeriesMembershipForBook,
	useSaveBookSeries: collectionHooks.useSaveBookSeries,
	useImportSeriesState: collectionHooks.useImportSeriesState,

	// ── Bookmarks ─────────────────────────────────────────────────────────
	useBookmarks: bookmarkHooks.useBookmarks,
	useAddBookmark: bookmarkHooks.useAddBookmark,
	useToggleBookmark: bookmarkHooks.useToggleBookmark,
	useRenameBookmark: bookmarkHooks.useRenameBookmark,
	useDeleteBookmark: bookmarkHooks.useDeleteBookmark,

	// ── Wishlist ──────────────────────────────────────────────────────────
	useWishlist: wishlistHooks.useWishlist,
	useWishlistEntry: wishlistHooks.useWishlistEntry,
	useToggleWishlist: wishlistHooks.useToggleWishlist,

	// ── Your storage ──────────────────────────────────────────────────────
	useConnections: connectorHooks.useConnections,
	useSaveConnection: connectorHooks.useSaveConnection,
	useRemoveConnection: connectorHooks.useRemoveConnection,
	useForgetConnectionKeys: connectorHooks.useForgetConnectionKeys,

	// ── Smart shelves ─────────────────────────────────────────────────────
	useSmartShelfRows: smartShelfHooks.useSmartShelfRows,
	useCreateSmartShelf: smartShelfHooks.useCreateSmartShelf,
	useUpdateSmartShelf: smartShelfHooks.useUpdateSmartShelf,
	useDeleteSmartShelf: smartShelfHooks.useDeleteSmartShelf,

	// ── Stats ─────────────────────────────────────────────────────────────
	useStatsPeriodTotals: statsHooks.usePeriodTotals,
	useStatsClosedPeriodTotals: statsHooks.useClosedPeriodTotals,
	useStatsStreak: statsHooks.useStreak,
	useStatsTopBooks: statsHooks.useTopBooks,
	useStatsWpmTrend: statsHooks.useWpmTrend,
	useStatsHourHistogram: statsHooks.useHourHistogram,
	/** One speed model for every speed and time estimate (see @lesefluss/core speed-model). */
	useStatsSpeedModel: statsHooks.useSpeedModel,
	useStatsSpeedModelWithout: statsHooks.useSpeedModelWithout,
	useStatsSpeedModelEarlier: statsHooks.useSpeedModelEarlier,
	useStatsSpeedInsights: statsHooks.useSpeedInsights,
	useStatsMilestones: statsHooks.useMilestones,
	useSpeedTests: speedTestHooks.useSpeedTests,
	useSaveSpeedTest: speedTestHooks.useSaveSpeedTest,
	useStatsSpeedTab: statsHooks.useSpeedTab,
	useStatsBook: statsHooks.useBookStats,
	useStatsCurrentlyReading: statsHooks.useCurrentlyReading,
	useStatsFinishedBooks: statsHooks.useFinishedBooks,
	useStatsFinishedTitles: statsHooks.useFinishedTitles,
	useStatsRecords: statsHooks.useReadingRecords,
	useStatsDailyReading: statsHooks.useDailyReading,

	// ── Reading sessions ──────────────────────────────────────────────────
	useBookReadingSessions: readingSessionHooks.useBookReadingSessions,
	useReadingSessionCount: readingSessionHooks.useReadingSessionCount,
	useDeleteReadingSessions: readingSessionHooks.useDeleteReadingSessions,
	useUpdateReadingSession: readingSessionHooks.useUpdateReadingSession,
	useAllReadingSessions: readingSessionHooks.useAllReadingSessions,

	// ── Danger Zone (bulk deletions) ───────────────────────────────────────
	/** Mutation: hard-delete every highlight on this device + sync. */
	useDeleteAllHighlights: dangerZoneHooks.useDeleteAllHighlights,

	/** Mutation: hard-delete every glossary entry (including global) + sync. */
	useDeleteAllGlossary: dangerZoneHooks.useDeleteAllGlossary,

	/** Mutation: wipe reading sessions on server + locally. */
	useDeleteAllReadingSessions: dangerZoneHooks.useDeleteAllReadingSessions,

	/** Mutation: tombstone every series + book and clean up files on disk. */
	useDeleteLibrary: dangerZoneHooks.useDeleteLibrary,

	/** Mutation: run every danger-zone deletion in sequence (preserves auth/settings). */
	useDeleteEverything: dangerZoneHooks.useDeleteEverything,
};
