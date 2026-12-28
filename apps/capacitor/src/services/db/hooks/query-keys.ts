/**
 * Centralised react-query key factory.
 *
 * Rules:
 *   - All keys are `as const` tuples so TypeScript can narrow them.
 *   - Broader keys are prefixes of narrower ones so that
 *     invalidateQueries({ queryKey: bookKeys.all }) automatically
 *     invalidates all book detail + content queries too.
 *
 * Key hierarchy:
 *   ['books']                      ← all books list
 *   ['book-covers']                ← covers map (separate because it's a different query)
 *   ['books', id]                  ← single book metadata
 *   ['books', id, 'content']       ← single book content (large, keyed separately)
 *   ['settings']                   ← single settings row
 */

import { startOfLocalDay } from "../../../utils/date-utils";

/** Under `["books"]`, so adding, deleting or syncing books also refreshes counts and members. */
export const collectionKeys = {
	all: ["books", "collections"] as const,
	members: (collectionId: string) => ["books", "collections", "members", collectionId] as const,
	ofBook: (bookId: string) => ["books", "collections", "of-book", bookId] as const,
	seriesOfBook: (bookId: string) => ["books", "collections", "series-of-book", bookId] as const,
	memberships: ["books", "collections", "memberships"] as const,
	seriesMemberships: ["books", "collections", "series-memberships"] as const,
	membershipDetails: ["books", "collections", "membership-details"] as const,
	memberRows: (collectionId: string) =>
		["books", "collections", "member-rows", collectionId] as const,
	entries: (collectionId: string) => ["books", "collections", "entries", collectionId] as const,
	importSeries: (seriesKey: string) =>
		["books", "collections", "import-series", seriesKey] as const,
	listPlaces: ["books", "collections", "list-places"] as const,
};

/** Under `["books"]` like collections, so a sync pull's book invalidation also refreshes shelves. */
export const smartShelfKeys = {
	all: ["books", "smart-shelves"] as const,
};

/** A book's text or word index: big, and a position save never changes them. */
export function isBookPayloadKey(key: readonly unknown[]): boolean {
	return key[0] === "books" && (key[2] === "content" || key[2] === "word-index");
}

/** Under `["books"]`, so a sync pull and every import refresh it. */
export const wishlistKeys = {
	all: ["books", "wishlist"] as const,
};

export const bookKeys = {
	/** All books list - invalidate this to refresh the library grid. */
	all: ["books"] as const,

	/** Single book metadata. */
	detail: (id: string) => ["books", id] as const,

	/** Where the book's original file is kept; it lands after the import has committed the row. */
	filePath: (id: string) => ["books", id, "file-path"] as const,

	/** The byte size of the book's kept file on this device. */
	fileSize: (id: string, filePath: string) => ["books", id, "file-size", filePath] as const,

	/** Single book content (large text + cover + chapters). */
	content: (id: string) => ["books", id, "content"] as const,

	/** A book's stored chapters alone, without its text. */
	chapters: (id: string) => ["books", id, "content", "chapters"] as const,

	/** Cover images map (bookId → base64 data URL). */
	covers: ["book-covers"] as const,

	/** One book's cover. */
	cover: (id: string) => ["book-covers", id] as const,
	/** One book's cover from its file, ignoring a picked one. */
	fileCover: (id: string) => ["book-covers", id, "file"] as const,
	customCover: (id: string) => ["book-covers", id, "custom"] as const,

	/** Every non-tombstoned book row including series chapters. */
	allIncludingChapters: ["books", "all-including-chapters"] as const,

	/** catalogId → book id for the library. Under `all` so imports and deletes refresh it. */
	catalogIds: ["books", "catalog-ids"] as const,

	/** All highlights for a book, ordered by position. */
	highlights: (id: string) => ["books", id, "highlights"] as const,

	/** bookId → highlight count, for the library table. Under `all` so returning to the library refreshes it. */
	highlightCounts: ["books", "highlight-counts"] as const,

	/** Bookmarks of a book, in reading order. */
	bookmarks: (id: string) => ["books", id, "bookmarks"] as const,

	/** Glossary entries visible inside a book (book-scoped + global). */
	glossary: (id: string) => ["books", id, "glossary"] as const,

	/** Deserialized WordIndex for a book (ADR-0002). Keyed separately from content. */
	wordIndex: (id: string) => ["books", id, "word-index"] as const,

	/** Body image metadata for a book (no bytes). */
	images: (id: string) => ["books", id, "images"] as const,
};

export const glossaryKeys = {
	/** Every key under this prefix — invalidate when any entry changes. */
	all: ["glossary"] as const,
};

export const settingsKeys = {
	/** The single settings row. */
	all: ["settings"] as const,
};

/** Under `["settings"]`, so a sync pull refreshes it. */
export const customThemeKeys = {
	all: ["settings", "custom-themes"] as const,
};

/** Under `["settings"]`, so a sync pull refreshes it. */
export const savedMixKeys = {
	all: ["settings", "saved-mixes"] as const,
};

/** Under `["settings"]`, so a sync pull refreshes it. */
export const connectorKeys = {
	all: ["settings", "connectors"] as const,
};

/** Outside `["settings"]`: added fonts are device-only, so a sync pull never re-reads them. */
export const customFontKeys = {
	all: ["custom-fonts"] as const,
};

/** Device-only, never synced: a sync pull never re-reads them. */
export const importedDictionaryKeys = {
	all: ["dictionaries"] as const,
	/** Under `all`, so adding a dictionary asks open lookups again. */
	lookup: (word: string, lang: string | null) =>
		["dictionaries", "lookup", word, lang ?? ""] as const,
};

/** Outside `["settings"]` and `["books"]`: a sync pull or a library refresh never asks the storage again. */
export const storageFileKeys = {
	size: (bookId: string) => ["storage-file", "size", bookId] as const,
	/** Whether a copy's file is known to be absent from its place (`isStorageFileMissing`). */
	copyMissing: (bookId: string, connectorId: string, path: string) =>
		["storage-file", "copy-missing", bookId, connectorId, path] as const,
};

export const readingSessionKeys = {
	/** All reading sessions across all books. */
	all: ["reading-sessions"] as const,

	/** One book's sessions, newest first, for its detail page. */
	book: (bookId: string) => ["reading-sessions", "book", bookId] as const,

	/** Row count, optionally scoped to one book. */
	count: (bookId?: string) => ["reading-sessions", "count", bookId ?? "all"] as const,

	/** Every session, newest first, for the Sessions tab. */
	list: ["reading-sessions", "list"] as const,
};

export const serialKeys = {
	/** Every key under this prefix — invalidate when any series changes. */
	all: ["serials"] as const,

	/** Library list of series (excludes tombstones). */
	list: ["serials", "list"] as const,

	/** Map<seriesId, chapterCount> — driven by a single COUNT(*) query. */
	counts: ["serials", "counts"] as const,

	/** Map<seriesId, SeriesActivity>. Totals + read-state per series for library filter/sort. */
	activity: ["serials", "activity"] as const,

	/** Map<seriesId, SeriesChapterLength[]>: every chapter's length and progress, for the cards' time. */
	lengths: ["serials", "lengths"] as const,

	/** Single series row by id (used by SeriesDetail). */
	detail: (seriesId: string) => ["serials", "detail", seriesId] as const,

	/** Resume target — the chapter to open when the series card is tapped. */
	entry: (seriesId: string) => ["serials", "entry", seriesId] as const,

	/** Free-text search across providers. `provider` narrows the fan-out. */
	search: (query: string, provider?: string) =>
		["serials", "search", query, provider ?? null] as const,

	/** Popular/trending shelf — empty-state surface on the web-novels page. */
	popular: (provider?: string, window?: string) =>
		["serials", "popular", provider ?? null, window ?? null] as const,

	/** One provider's search, page by page. */
	searchPages: (query: string, provider: string, status?: string) =>
		["serials", "search-pages", query, provider, status ?? null] as const,

	/** Ordered chapter rows (books) for a series. Subset of serialKeys.all. */
	chapters: (seriesId: string) => ["serials", "chapters", seriesId] as const,
};

export const statsKeys = {
	/** Every key under this prefix. Invalidate when sessions change. */
	all: ["stats"] as const,

	/**
	 * Period totals scoped by [start, end]. The end is quantised to the local day
	 * because callers pass `Date.now()`, which would mint a fresh key on every
	 * visit and never hit the cache. Writes invalidate `statsKeys.all`, so a
	 * day-stable key cannot go stale behind a new session.
	 */
	periodTotals: (start: number, end: number) =>
		["stats", "period", start, startOfLocalDay(end)] as const,

	/**
	 * Totals for a closed historical window. Unlike the live one this cannot
	 * quantise its end: the comparison window is clipped to the same elapsed
	 * offset as the current one, so two times of day on the same date describe
	 * genuinely different windows.
	 */
	closedPeriodTotals: (start: number, end: number) =>
		["stats", "period", "closed", start, end] as const,

	/** Current and longest streak. */
	streak: ["stats", "streak"] as const,

	/** Top-N books since a cutoff. */
	topBooks: (since: number, limit: number) => ["stats", "top-books", since, limit] as const,

	/** One mode's WPM trend over a speed window, as of one local day. */
	wpmTrend: (window: string, mode: string, dayStart: number) =>
		["stats", "wpm-trend", window, mode, dayStart] as const,

	/** Hour-of-day histogram. */
	hourHistogram: ["stats", "hour-histogram"] as const,

	/** The speed model behind every speed and time estimate. */
	speedModel: (window: string) => ["stats", "speed-model", window] as const,
	/** The speed model without some sittings: the average a finished visit is compared with. */
	speedModelWithout: (window: string, sessionIds: readonly string[]) =>
		["stats", "speed-model", window, "without", ...sessionIds] as const,
	/** The speed model as it stood at an earlier time: the base of the speed delta. */
	speedModelAsOf: (window: string, asOf: number) =>
		["stats", "speed-model", window, "as-of", asOf] as const,
	/** The Speed tab's insight tiles over a speed window. */
	speedInsights: (window: string) => ["stats", "speed-insights", window] as const,
	/** The Speed tab's per-book rows and records, all time. */
	speedTab: ["stats", "speed-tab"] as const,
	milestones: ["stats", "milestones"] as const,
	/** Under stats: a new test moves the speed model and the trend's markers. */
	speedTests: ["stats", "speed-tests"] as const,

	/** Per-book stats card on book detail. */
	book: (bookId: string) => ["stats", "book", bookId] as const,

	/** A book's active reading goal and its plan. Under stats so new sessions refresh it. */
	goalPlan: (bookId: string, dayKey: string, window: string) =>
		["stats", "goal-plan", bookId, dayKey, window] as const,
	/** Every active goal's plan, for the sidebar's total of today. */
	activeGoalPlans: (dayKey: string, window: string) =>
		["stats", "goal-plan", "active", dayKey, window] as const,
	/** The book the sidebar continues. Under stats: every finished sitting can change it. */
	lastReadBook: ["stats", "last-read-book"] as const,
	/** Every plan of one book. Its position counts too, so a move without a session must refresh it. */
	goalPlansOf: (bookId: string) => ["stats", "goal-plan", bookId] as const,

	/** Cover shelves on the stats page. */
	currentlyReading: ["stats", "currently-reading"] as const,
	finishedBooks: ["stats", "finished-books"] as const,
	finishedTitles: (start: number, end: number) =>
		["stats", "finished-titles", start, startOfLocalDay(end)] as const,

	/** All-time personal bests. */
	records: ["stats", "records"] as const,

	/** Per-day totals and streak days behind the streak calendar. */
	daily: ["stats", "daily"] as const,
};

/**
 * Shared mutation key for every book-import source (file picker, clipboard,
 * URL, plain text, share intent). Used by `useIsMutating` to detect any
 * in-flight import regardless of which component fired it.
 */
export const bookImportMutationKey = ["book-import"] as const;

/** One serial import, keyed by normalized series URL; a prefix match on `bookImportMutationKey` still sees it. */
export const serialImportMutationKey = (normalizedUrl: string) =>
	[...bookImportMutationKey, "serial", normalizedUrl] as const;

export const serialPreviewKeys = {
	/**
	 * Preview metadata for a series not in the library. Kept outside
	 * `serialKeys.all` on purpose: imports invalidate that subtree, and a
	 * refetch here would be a wasted provider round trip.
	 */
	byUrl: (url: string) => ["serial-preview", url] as const,
};

export const textIndexKeys = {
	/** Whether book text is searchable here, how much of the library is indexed and its size. */
	status: ["text-index", "status"] as const,
	/** The library search's note: searchable here, switched on, how much is indexed. */
	coverage: ["text-index", "coverage"] as const,
};

export const syncKeys = {
	all: ["sync"] as const,
	/** Book ids the server holds content for, from the local cache the pull maintains. */
	serverContentIds: ["sync", "server-content-ids"] as const,
	/** Cloud storage use and the books refused for lack of it. */
	cloudStorage: ["sync", "cloud-storage"] as const,
	/** The account's stored original files, from the server; under `cloudStorage`, so whatever refreshes that refreshes this. */
	syncedFiles: ["sync", "cloud-storage", "synced-files"] as const,
	/** The size of a book's own file on this device, which `book.size` (the text) is not. */
	originalBytes: (filePath: string) => ["sync", "original-bytes", filePath] as const,
	/** Books the server left out of the last pull because this build cannot read them. */
	withheldBooks: ["sync", "withheld-books"] as const,
	serverOlder: ["sync", "server-older"] as const,
	serverSharesConnectors: ["sync", "server-shares-connectors"] as const,
	serverSharesHighlights: ["sync", "server-shares-highlights"] as const,
	serverMovesPlaces: ["sync", "server-moves-places"] as const,
};

export const socialKeys = {
	/** Every social query. Cleared on sign-out. */
	all: ["social"] as const,

	/** The signed-in user's own profile and visibility settings. */
	ownProfile: ["social", "own-profile"] as const,

	/** Friends, incoming and outgoing requests, blocked users. */
	relationships: ["social", "relationships"] as const,

	/** The user's current invite link, or null. */
	invite: ["social", "invite"] as const,

	/** Read-only preview of someone else's invite link. */
	invitePreview: (token: string) => ["social", "invite-preview", token] as const,
	/** The same preview as a signed-out visitor sees it: only the inviter's card. */
	invitePreviewSignedOut: (token: string) =>
		["social", "invite-preview-signed-out", token] as const,

	/** The inbox pages. */
	inbox: ["social", "inbox"] as const,
	/** Activity feed pages of the viewer and their friends. */
	feed: ["social", "feed"] as const,

	/** Unread inbox items, behind the Social tab badge. */
	unread: ["social", "unread"] as const,

	/** Open shares of one of the user's own books. */
	sharesForBook: (bookId: string) => ["social", "shares-for-book", bookId] as const,

	/** Collection lists the user shared, and the copies they hold from friends. */
	collectionShares: ["social", "collection-shares"] as const,
	collectionReadAll: ["social", "collection-read"] as const,
	/** Where the two readers of a shared list are, as one of them sees it. */
	collectionRead: (shareId: string) => ["social", "collection-read", shareId] as const,
	/** The sender's list behind a held copy, as of the copy's last update. */
	collectionShareSnapshot: (shareId: string, updatedAt: number) =>
		["social", "collection-share-snapshot", shareId, updatedAt] as const,

	/** Another user's profile as the viewer may see it; the preview flag is part of the key. */
	profileView: (userId: string, asFriend: boolean) =>
		["social", "profile-view", userId, asFriend] as const,
	/** Prefix of every profile view, for changes that show on profiles. */
	profileViews: ["social", "profile-view"] as const,
	/** The user's own highlights shared with friends. */
	highlightShares: ["social", "highlight-shares"] as const,

	/** The user's buddy reads, active and finished. */
	buddyReads: ["social", "buddy-reads"] as const,
	/** Who reads an own book's file (LESE-397.3); under "social", so sign-out drops it. */
	bookReaders: (bookId: string) => ["social", "book-readers", bookId] as const,

	/** One buddy read with its participants. */
	buddyRead: (id: string) => ["social", "buddy-read", id] as const,

	/** Other participants' positions, for the reader's markers. */
	buddyReadProgress: (id: string) => ["social", "buddy-read-progress", id] as const,

	/** A buddy read's discussion as the server gates it for this user. */
	buddyReadDiscussion: (id: string) => ["social", "buddy-read-discussion", id] as const,

	/** Which push categories the account wants, shared by all its devices. */
	pushPreferences: ["social", "push-preferences"] as const,
};

/** This device's OS notification permission; not account data, so it survives sign-out. */
export const pushPermissionKey = ["push-permission"] as const;
