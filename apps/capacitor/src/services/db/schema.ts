import {
	type BookStatus,
	type ConnectorKind,
	type HexColor,
	type PaginationStyle,
	type PositionUnit,
	type ReaderColumns,
	type ReaderOrientation,
	type ReaderTextWidth,
	type ReadingGoalMode,
	type ReadingGoalStatus,
	type ReadingMode,
	type SpeedWindow,
	type TapZonePreset,
	type ThemeMode,
	type ThemeSide,
	type WishlistKind,
	type WordPosition,
	wordPos,
} from "@lesefluss/core";
import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";

// NOTE: id is a random 8-char hex string generated at import time.
// It doubles as the book identity on the ESP32 (stored in book.hash after transfer).

/**
 * Device connection history - tracks ESP32 devices we've connected to
 */
export const devices = sqliteTable("devices", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	lastConnected: integer("last_connected").notNull(),
	/**
	 * Descriptor id (see services/devices/index.ts registry). Null on legacy
	 * rows; treat null as the single-book descriptor.
	 */
	descriptorId: text("descriptor_id"),
});

/**
 * RSVP settings - single row (id = 1), mirrors ESP32 config.py
 */
export const settings = sqliteTable("settings", {
	id: integer("id").primaryKey(),
	wpm: integer("wpm").notNull().default(350),
	delayComma: real("delay_comma").notNull().default(2.0),
	delayPeriod: real("delay_period").notNull().default(3.0),
	accelStart: real("accel_start").notNull().default(2.0),
	accelRate: real("accel_rate").notNull().default(0.1),
	xOffset: integer("x_offset").notNull().default(30),
	// ui-rules-allow: hex-colour -- the stored default of a user-chosen colour
	focalLetterColor: text("focal_letter_color").$type<HexColor>().notNull().default("#ff0000"),
	wordOffset: integer("word_offset").notNull().default(5),
	inverse: integer("inverse", { mode: "boolean" }).notNull().default(false),
	bleOn: integer("ble_on", { mode: "boolean" }).notNull().default(true),
	devMode: integer("dev_mode", { mode: "boolean" }).notNull().default(false),
	displayOffTimeout: integer("display_off_timeout").notNull().default(60),
	deepSleepTimeout: integer("deep_sleep_timeout").notNull().default(120),
	brightness: integer("brightness").notNull().default(100),
	readerTheme: text("reader_theme").notNull().default("dark"),
	readerFontSize: integer("reader_font_size").notNull().default(16),
	readerFontFamily: text("reader_font_family").notNull().default("sans"),
	readerBold: integer("reader_bold", { mode: "boolean" }).notNull().default(false),
	readerTextAlign: text("reader_text_align").notNull().default("left"),
	// Null = never set; see hyphenates().
	readerHyphenation: integer("reader_hyphenation", { mode: "boolean" }),
	// Device-only: an added font (`custom_fonts`) shown in place of readerFontFamily while it is here.
	readerCustomFont: text("reader_custom_font"),
	readerRuler: integer("reader_ruler", { mode: "boolean" }).notNull().default(false),
	readerRulerLines: integer("reader_ruler_lines").notNull().default(1),
	readerLineSpacing: real("reader_line_spacing").notNull().default(1.8),
	readerMargin: integer("reader_margin").notNull().default(20),
	readerLetterSpacing: real("reader_letter_spacing").notNull().default(0),
	readerWordSpacing: real("reader_word_spacing").notNull().default(0),
	readerParagraphSpacing: real("reader_paragraph_spacing").notNull().default(1.1),
	readerActiveWordUnderline: integer("reader_active_word_underline", { mode: "boolean" })
		.notNull()
		.default(true),
	readerGlossaryUnderline: integer("reader_glossary_underline", { mode: "boolean" })
		.notNull()
		.default(true),
	showReadingTime: integer("show_reading_time", { mode: "boolean" }).notNull().default(true),
	showLiveWpm: integer("show_live_wpm", { mode: "boolean" }).notNull().default(false),
	speedWindow: text("speed_window").$type<SpeedWindow>().notNull().default("recent"),
	// Local-only sync opt-outs. Never added to SYNCED_SETTING_KEYS; off-state is
	// non-destructive (server keeps its copy, this device stops pushing/merging).
	syncHighlights: integer("sync_highlights", { mode: "boolean" }).notNull().default(true),
	syncGlossary: integer("sync_glossary", { mode: "boolean" }).notNull().default(true),
	syncStats: integer("sync_stats", { mode: "boolean" }).notNull().default(true),
	defaultReaderMode: text("default_reader_mode")
		.$type<"scroll" | "rsvp">()
		.notNull()
		.default("scroll"),
	paginationStyle: text("pagination_style").$type<PaginationStyle>().notNull().default("scroll"),
	onboardingCompleted: integer("onboarding_completed", { mode: "boolean" })
		.notNull()
		.default(false),
	appFontSize: integer("app_font_size").notNull().default(16),
	lastSeenChangelogDate: text("last_seen_changelog_date").notNull().default(""),
	pageTurnAnimation: integer("page_turn_animation", { mode: "boolean" }).notNull().default(true),
	pageTurnStyle: text("page_turn_style").notNull().default("slide"),
	autoOpenLastBook: integer("auto_open_last_book", { mode: "boolean" }).notNull().default(false),
	showSessionSummary: integer("show_session_summary", { mode: "boolean" }).notNull().default(true),
	einkMode: integer("eink_mode", { mode: "boolean" }).notNull().default(false),
	// Null = never set; see volumeKeysFor.
	volumeKeyPageTurn: integer("volume_key_page_turn", { mode: "boolean" }),
	volumeKeyInvert: integer("volume_key_invert", { mode: "boolean" }).notNull().default(false),
	themeMode: text("theme_mode").$type<ThemeMode>().notNull().default("manual"),
	themeLight: text("theme_light").notNull().default("light"),
	themeDark: text("theme_dark").notNull().default("dark"),
	themeManual: text("theme_manual").$type<ThemeSide>().notNull().default("dark"),
	themeScheduleFrom: text("theme_schedule_from").notNull().default("21:00"),
	themeScheduleTo: text("theme_schedule_to").notNull().default("07:00"),
	// Ids of hard-to-read themes the user chose to keep, space-separated; device-local.
	themeKept: text("theme_kept").notNull().default(""),
	readerKeepScreenOn: integer("reader_keep_screen_on", { mode: "boolean" })
		.notNull()
		.default(false),
	readerOrientation: text("reader_orientation")
		.$type<ReaderOrientation>()
		.notNull()
		.default("auto"),
	readerFullscreen: integer("reader_fullscreen", { mode: "boolean" }).notNull().default(false),
	readerSystemBrightness: integer("reader_system_brightness", { mode: "boolean" })
		.notNull()
		.default(true),
	readerBrightness: integer("reader_brightness").notNull().default(50),
	readerColumns: text("reader_columns").$type<ReaderColumns>().notNull().default("auto"),
	readerTextWidth: text("reader_text_width").$type<ReaderTextWidth>().notNull().default("medium"),
	readerStatusLine: integer("reader_status_line", { mode: "boolean" }).notNull().default(false),
	readerStatusItems: text("reader_status_items")
		.notNull()
		.default("page,percent,chapterLeft,clock"),
	tapZones: text("tap_zones").$type<TapZonePreset>().notNull().default("default"),
	autoScrollSpeed: integer("auto_scroll_speed").notNull().default(20),
	useOwnStorage: integer("use_own_storage", { mode: "boolean" }).notNull().default(false),
	ttsWpm: integer("tts_wpm").notNull().default(180),
	ttsPitch: real("tts_pitch").notNull().default(1.0),
	ttsRewindWords: integer("tts_rewind_words").notNull().default(8),
	// JSON object of primary language ("de", or "default") → voice name; see parseVoiceChoices.
	ttsVoices: text("tts_voices").notNull().default("{}"),
	ttsFollow: integer("tts_follow", { mode: "boolean" }).notNull().default(true),
	rsvpAudio: integer("rsvp_audio", { mode: "boolean" }).notNull().default(false),
	// JSON, null = never set; see parseAmbienceMix.
	ambienceMix: text("ambience_mix"),
	// Device-only: whether the mix plays here.
	ambienceOn: integer("ambience_on", { mode: "boolean" }).notNull().default(false),
	// Device-only: whether a mix left on starts with the next book.
	ambienceAutoStart: integer("ambience_auto_start", { mode: "boolean" }).notNull().default(true),
	// Device-only: lookup source ids in the user's order, space-separated; see orderedSources.
	dictionaryOrder: text("dictionary_order").notNull().default(""),
	wiktionaryEnabled: integer("wiktionary_enabled", { mode: "boolean" }).notNull().default(true),
	wikipediaEnabled: integer("wikipedia_enabled", { mode: "boolean" }).notNull().default(true),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * Books library - metadata only.
 * Large data (content, cover, chapters) lives in `bookContent`.
 */
export const books = sqliteTable("books", {
	id: text("id").primaryKey(), // random 8-char hex, also used as book.hash on ESP32
	title: text("title").notNull(),
	author: text("author"),
	fileFormat: text("file_format").notNull().default("txt"), // 'txt' | 'md' | 'epub' | 'fb2' | 'docx' | 'mobi' | 'html' | 'pdf' | 'cbz'
	/**
	 * The kept original (see services/originals): `originals/<sha256>.<ext>`
	 * under Directory.Data on native and under `/lesefluss` in OPFS on web, or a
	 * pre-3.0 `books/<id>.<ext>` until the start-up move. Null for txt and books
	 * that came through sync. Device-local, like the two columns below.
	 */
	filePath: text("file_path"),
	originalSha256: text("original_sha256"),
	originalFormat: text("original_format"),
	/** `IMPORTER_VERSION` or `BOOK_FORMAT_IMPORTER_VERSION` of the import that produced this row's text and markup; null when unknown. */
	importerVersion: integer("importer_version"),
	/** Importer version the upgrade pipeline (services/book-upgrade) last ran with on this device; device-local. */
	upgradeImporterVersion: integer("upgrade_importer_version"),
	size: integer("size").notNull().default(0), // byte length of plain text content
	/** Canonical reading position in word units. See ADR-0002. */
	wordPosition: integer("word_position").$type<WordPosition>().notNull().default(wordPos(0)),
	/** Total words in the book. */
	wordCount: integer("word_count").notNull().default(0),
	/**
	 * What `wordPosition` and `wordCount` count. A page book (only pages, no
	 * words) keeps `page * POSITIONS_PER_PAGE + permille` and `pageCount * 1000`
	 * in them, so every position consumer keeps working on one integer.
	 */
	positionUnit: text("position_unit").$type<PositionUnit>().notNull().default("word"),
	/** SHA-256 of the file the user imported, set once; the link-up fingerprint for page books. A file replaced in the user's storage brings its own. */
	sourceSha256: text("source_sha256"),
	/** Bytes of the book's file in the user's storage as this device last saw it; device-local. */
	sourceSize: integer("source_size"),
	/** The file was replaced in the storage, so the server's fingerprint names the old one and is never taken; device-local. */
	sourceReplaced: integer("source_replaced", { mode: "boolean" }).notNull().default(false),
	/** On a tombstone: the page book of the same file this one was merged into. */
	mergedInto: text("merged_into"),
	/** Per-book page options (JSON), stamped by `pageOptionsUpdatedAt`, never by the position revision. */
	pageOptions: text("page_options"),
	pageOptionsUpdatedAt: integer("page_options_updated_at").notNull().default(0),
	/** Stamps the picture in `book_custom_covers`; a stamp without a row there is a reset to the file's cover. */
	customCoverUpdatedAt: integer("custom_cover_updated_at").notNull().default(0),
	isActive: integer("is_active", { mode: "boolean" }).notNull().default(false), // true = this book is currently on the ESP32 (at most one row at a time)
	addedAt: integer("added_at").notNull(),
	lastRead: integer("last_read"),
	/** When the book was finished (core `isFinished`): set by reading to its end
	 *  or Mark as finished, cleared only by Mark as not finished. Distinct from
	 *  `lastRead`, which moves every time the book is reopened. */
	finishedAt: integer("finished_at"),
	/** Revision of `finishedAt`, epoch ms; 0 until the reader finishes or marks it.
	 *  The newer revision wins on sync, a cleared finish included. */
	finishedUpdatedAt: integer("finished_updated_at").notNull().default(0),
	/** Start of the first real sitting (`REAL_SITTING_MS`), which is what puts a
	 *  book on Reading; a scroll that only saves a position leaves it null. Only
	 *  ever set, earliest wins across devices. */
	firstSittingAt: integer("first_sitting_at"),
	/** TokenizerVersion the book's word positions count by; set with its content. */
	tokenizerVersion: integer("tokenizer_version").notNull().default(1),
	/** Revision of the text in `book_content` (see @lesefluss/core book-revisions); set with it. */
	contentRev: integer("content_rev").notNull().default(1),
	/** `revisionContentHash` of that text, kept past the first revision so a push can name it. */
	contentHash: text("content_hash"),
	source: text("source"), // 'gutenberg' | 'standard_ebooks' | 'url' | 'serial' | null (null = locally imported)
	catalogId: text("catalog_id"), // e.g. 'gutenberg:1342', 'se:mary-shelley/frankenstein'
	sourceUrl: text("source_url"), // original URL for source='url' imports
	/** The connection the book's file is kept in, and the file there: an S3 key, or an OPDS entry id and acquisition path. */
	sourceConnectorId: text("source_connector_id"),
	sourcePath: text("source_path"),
	/** When the place above was last moved; a newer one wins on sync. 0 = never moved. */
	placeUpdatedAt: integer("place_updated_at").notNull().default(0),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false), // tombstone — pushed to server then hard-deleted on next pull
	// Serial/web-novel chapter membership. NULL series_id = standalone book.
	seriesId: text("series_id"),
	chapterIndex: integer("chapter_index"), // 0-based ordering within series
	chapterSourceUrl: text("chapter_source_url"), // stable identity key for chapter-level upstream
	chapterStatus: text("chapter_status")
		.$type<"pending" | "fetched" | "locked" | "error">()
		.notNull()
		.default("fetched"),
	/**
	 * Reason a `chapter_status = "error"` chapter failed (e.g.
	 * `FETCH_FAILED:525`, `CONTENT_NOT_FOUND`, `AO3_TITLE_NOT_FOUND`). Cleared
	 * on successful fetch. Surfaced verbatim in the reader's error overlay so
	 * users (and the dev) can tell network failures from page-shape regressions.
	 */
	chapterError: text("chapter_error"),
	description: text("description"),
	/** BCP 47 tag ("en", "de-AT"). Null when the importer could not tell. */
	language: text("language"),
	/**
	 * Explicit shelf. NULL means "derive from reading progress" (see
	 * `bookStatus()` in @lesefluss/core); a value set by the reader holds until a
	 * real sitting moves Want to read or Dropped back to NULL.
	 *
	 * Unlike `series.provider` this carries no SQL CHECK: the column is added to
	 * an existing table, and SQLite can only gain a table constraint by rebuilding
	 * the table. The union type plus the Zod enum on the sync boundary are the
	 * enforcement.
	 */
	status: text("status").$type<BookStatus>(),
	/** Half-stars: 1-10, where 7 is three and a half. NULL = unrated. */
	rating: integer("rating"),
	/** Reader's own notes, as opposed to `description` (the blurb). */
	review: text("review"),
	/** JSON array of tag labels: `["scifi","favorites"]`. NULL = untagged. */
	tags: text("tags"),
	/** Keep this book off the reader's social profile and out of its stats. */
	hideFromProfile: integer("hide_from_profile", { mode: "boolean" }).notNull().default(false),
	/**
	 * Opaque identity of the content's origin, handed out by the server on pull.
	 * Two books with the same key hold the same word stream, whoever uploaded
	 * them. Null until the book has been pushed and pulled once; never pushed.
	 */
	originKey: text("origin_key"),
	/** Another account's book, shared to this one: only the origin's owner revises its text. Device-local, from the pull. */
	isCopy: integer("is_copy", { mode: "boolean" }).notNull().default(false),
	/**
	 * A copy's storage place, the origin owner's: their connection id and file
	 * there, the owner's account and their name for the connection. Device-local,
	 * replaced on every pull and never pushed; `sourceConnectorId` stays the
	 * user's own. `copyPlaceWithheld` marks a copy with a place the server no
	 * longer tells this account (she left the read).
	 */
	copyConnectorId: text("copy_connector_id"),
	copyPath: text("copy_path"),
	copyOwnerId: text("copy_owner_id"),
	copyConnectorLabel: text("copy_connector_label"),
	copyPlaceWithheld: integer("copy_place_withheld", { mode: "boolean" }).notNull().default(false),
	/**
	 * Revision of the reading position, epoch ms. Moves when `word_position` or
	 * `last_read` moves and at no other time.
	 *
	 * This is deliberately NOT a general row revision. Every released build reads
	 * it as the position's stamp and adopts the server's position whenever it is
	 * higher, so a metadata edit moving it would make those builds discard
	 * unpushed reading. Reader-editable fields use `metadata_updated_at`.
	 */
	updatedAt: integer("updated_at").notNull().default(0),
	/** Revision of the reader-editable fields (description, language, status,
	 *  rating, review, tags), epoch ms. Seeded from `updated_at` in 0032. */
	metadataUpdatedAt: integer("metadata_updated_at").notNull().default(0),
	/** Book-level series ("Foundation"), unrelated to the serial `seriesId`. */
	seriesName: text("series_name"),
	/** Number within `seriesName`; decimals allowed (2.5). */
	seriesIndex: real("series_index"),
	/** Volume within `seriesName` (ComicInfo `Volume`); an entry naming another volume never links to it. */
	seriesVolume: text("series_volume"),
	/** Revision of `seriesName`, `seriesIndex` and `seriesVolume` only, epoch ms. Outside the
	 *  metadata group so a tag or rating edit elsewhere never undoes a series edit. */
	seriesUpdatedAt: integer("series_updated_at").notNull().default(0),
});

/**
 * Series — one row per imported web-novel/serial. Chapters are `books` rows
 * with `series_id` set; chapter count is `COUNT(*)` (no denormalized cache).
 */
export const series = sqliteTable(
	"series",
	{
		id: text("id").primaryKey(), // 8-char hex
		title: text("title").notNull(),
		author: text("author"),
		coverImage: text("cover_image"), // base64 data URL
		description: text("description"),
		sourceUrl: text("source_url").notNull(), // canonical series page
		tocUrl: text("toc_url").notNull(), // URL polled for chapter list updates
		provider: text("provider")
			.$type<"ao3" | "scribblehub" | "royalroad" | "ffnet" | "wuxiaworld" | "rss">()
			.notNull(),
		lastCheckedAt: integer("last_checked_at"),
		createdAt: integer("created_at").notNull(),
		deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		check(
			"series_provider_check",
			sql`${t.provider} IN ('ao3', 'scribblehub', 'royalroad', 'ffnet', 'wuxiaworld', 'rss')`,
		),
	],
);

/**
 * Book content - large data stored separately from metadata.
 * Keeps list queries lightweight (no multi-MB content in result sets).
 *
 * - content: full plain text (for ESP32 transfer + RSVP reader)
 * - coverImage: base64-encoded cover art extracted from EPUB
 * - chapters: JSON array of [{title: string, startWord: number}]
 */
export const bookContent = sqliteTable("book_content", {
	bookId: text("book_id").primaryKey(),
	content: text("content").notNull(),
	coverImage: text("cover_image"),
	chapters: text("chapters"), // JSON: [{title: string, startWord: number}]
	/**
	 * Serialized WordIndex (see @lesefluss/core). UTF-8 JSON text. Populated
	 * on book import and chapter-fetch commit. NULL until then. Invalidated
	 * by setting to NULL when `content` changes. Stored as text rather than
	 * blob so the column matches the runtime (Capacitor's sqlite-proxy
	 * returns strings for TEXT columns).
	 */
	wordIndex: text("word_index"),
	/**
	 * External hyperlinks captured at import, as JSON `[{href, startWord, endWord}]`
	 * (ADR-0002 word positions). NULL for books imported before links were
	 * supported; the reader still linkifies bare URLs at render time.
	 */
	linkRanges: text("link_ranges"),
	/**
	 * Body images captured at import, as JSON `[{word, key, alt}]`: `word` is
	 * the position the image precedes (the word count for a trailing image),
	 * `key` joins `book_images`. `[]` for an EPUB without images; NULL only
	 * for books imported before images were captured (or non-EPUB formats),
	 * which the reader upgrades once on open. Device-local, never synced.
	 */
	imageAnchors: text("image_anchors"),
	/**
	 * Serialized BookMarkup (@lesefluss/core) of the content's revision. NULL
	 * for books imported before the format, which read as plain text.
	 */
	markup: text("markup"),
	/** JSON report of what the importer could not carry over; NULL when none was made. */
	importReport: text("import_report"),
});

/**
 * The revision of a book's text a paired single-book ESP32 holds, as this app
 * last sent it there. Device-local, never synced. While the book moves past that revision, the
 * row keeps what the device's byte offsets still need: the held revision's
 * serialized WordIndex and the maps that lead from it to the book's current
 * revision. Sending the device a book replaces its row.
 */
export const deviceBookRevisions = sqliteTable(
	"device_book_revisions",
	{
		/** `${deviceId} ${bookId}`: the long-text helpers address a row by one column. */
		id: text("id").primaryKey(),
		deviceId: text("device_id").notNull(),
		bookId: text("book_id").notNull(),
		contentRev: integer("content_rev").notNull(),
		/** SerializedWordIndex JSON of `contentRev`; null while that is the book's current revision. */
		wordIndex: text("word_index"),
		/** JSON `EqualRun[][]`, one map per revision from `contentRev + 1` on. */
		maps: text("maps").notNull().default("[]"),
		/** The `.rsvp` word-list stream a multi-book device was sent; null for a copy sent before it was kept, which is stream 1. */
		streamVersion: integer("stream_version"),
	},
	(t) => [index("device_book_revisions_book_idx").on(t.bookId)],
);

/**
 * The position revisions this device stamped, a few per book, so a restart
 * still tells its own rows from another device's. Device-local, never synced.
 */
export const ownPositionRevisions = sqliteTable(
	"own_position_revisions",
	{
		bookId: text("book_id").notNull(),
		rev: integer("rev").notNull(),
	},
	(t) => [primaryKey({ columns: [t.bookId, t.rev] })],
);

/**
 * Where each page of a PDF begins in the book's words, for page view. Device-local,
 * never synced: a stale row (any key differs from the book's) is rebuilt, never read.
 */
export const bookPageMaps = sqliteTable("book_page_maps", {
	bookId: text("book_id").primaryKey(),
	/** The book's `originalSha256` when built; "" for a file stored before it had one. */
	sourceSha256: text("source_sha256").notNull(),
	contentRev: integer("content_rev").notNull(),
	tokenizerVersion: integer("tokenizer_version").notNull(),
	/** JSON `(number | null)[]`: each page's first word, null for a page left unlinked. */
	starts: text("starts").notNull(),
	/** JSON `PageLinkStatus[]`, one per page. */
	pageStatus: text("page_status").notNull(),
	builtAt: integer("built_at").notNull(),
});

/**
 * A "Sync this file" upload that has not finished, kept so it continues after
 * a restart. Device-local and account-scoped; a signed URL is never stored.
 */
export const originalUploads = sqliteTable("original_uploads", {
	bookId: text("book_id").primaryKey(),
	sha256: text("sha256").notNull(),
	bytes: integer("bytes").notNull(),
	/** JSON `string[]`, one SHA-256 hex per part, so a restart does not read the file again to resume. */
	partHashes: text("part_hashes"),
	uploadId: text("upload_id"),
	/** The first part not yet confirmed sent under `uploadId`. */
	nextPart: integer("next_part").notNull().default(1),
	/** `auto`: a text book's original, sent unasked; it never fails or refuses aloud. */
	state: text("state", { enum: ["active", "auto", "failed", "refused"] }).notNull(),
	/** `failed`: the reason shown; `refused`: JSON `{needed, free, quota}`. */
	error: text("error"),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * The cover a reader picked for a book (base64 data URL), shown instead of the
 * file's. Off the `books` row so whole-row book reads do not load it.
 */
export const bookCustomCovers = sqliteTable("book_custom_covers", {
	bookId: text("book_id").primaryKey(),
	image: text("image").notNull(),
});

/**
 * Body image bytes, one row per distinct image file in a book. Separate from
 * `book_content` so opening a book never drags megabytes of base64 along with
 * the text. Device-local, never synced.
 */
export const bookImages = sqliteTable(
	"book_images",
	{
		bookId: text("book_id").notNull(),
		/** Resolved archive path of the image inside the EPUB. */
		key: text("key").notNull(),
		mime: text("mime").notNull(),
		width: integer("width").notNull().default(0),
		height: integer("height").notNull().default(0),
		/** Near-monochrome drawing on a bright page; the reader may invert it on dark themes. */
		isLineArt: integer("is_line_art", { mode: "boolean" }).notNull().default(false),
		/** Base64 payload without the `data:` prefix. */
		data: text("data").notNull(),
	},
	(t) => [primaryKey({ columns: [t.bookId, t.key] })],
);

/**
 * Which content-addressed image blobs a book uses (book format, LESE-85.10).
 * The bytes live in the blob store under `sha256`, once for every book that
 * holds the same image. Device-local, never synced.
 */
export const bookBlobs = sqliteTable(
	"book_blobs",
	{
		bookId: text("book_id").notNull(),
		sha256: text("sha256").notNull(),
		mime: text("mime").notNull(),
		width: integer("width").notNull().default(0),
		height: integer("height").notNull().default(0),
		isLineArt: integer("is_line_art", { mode: "boolean" }).notNull().default(false),
	},
	(t) => [
		primaryKey({ columns: [t.bookId, t.sha256] }),
		index("book_blobs_sha256_idx").on(t.sha256),
	],
);

/**
 * Highlights - per-book text annotations with optional notes.
 * Anchored on word + char-in-word (ADR-0002).
 */
export const highlights = sqliteTable("highlights", {
	id: text("id").primaryKey(),
	bookId: text("book_id").notNull(),
	startWord: integer("start_word").$type<WordPosition>().notNull(),
	startCharInWord: integer("start_char_in_word").notNull().default(0),
	endWord: integer("end_word").$type<WordPosition>().notNull(),
	endCharInWord: integer("end_char_in_word").notNull().default(0),
	color: text("color").notNull().default("yellow"), // 'yellow' | 'blue' | 'orange' | 'pink'
	note: text("note"),
	text: text("text"), // extracted text snippet - null for pre-existing highlights
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

// Inferred types for use across the app
export type Device = typeof devices.$inferSelect;
export type NewDevice = typeof devices.$inferInsert;

export type Settings = typeof settings.$inferSelect;
export type NewSettings = typeof settings.$inferInsert;

export type Book = typeof books.$inferSelect;
export type NewBook = typeof books.$inferInsert;

export type BookContent = typeof bookContent.$inferSelect;
export type NewBookContent = typeof bookContent.$inferInsert;

/**
 * Chapter entry as stored in bookContent.chapters JSON column.
 */
export type Chapter = {
	title: string;
	startWord: number;
	/** Nesting in the book's table of contents; absent at the top and in books imported before it was kept. */
	level?: number;
};

/**
 * External hyperlink as stored in bookContent.linkRanges JSON column.
 * Word positions are inclusive of startWord through endWord.
 */
export type LinkRange = { href: string; startWord: number; endWord: number };

/**
 * Body image position as stored in bookContent.imageAnchors JSON column.
 * The image renders before `word`; `key` joins `bookImages`.
 */
export type ImageAnchor = { word: number; key: string; alt: string };

export type BookImage = typeof bookImages.$inferSelect;
export type NewBookImage = typeof bookImages.$inferInsert;
export type BookBlob = typeof bookBlobs.$inferSelect;

export type Highlight = typeof highlights.$inferSelect;
export type NewHighlight = typeof highlights.$inferInsert;

/**
 * Glossary entries — per-book or global recurring-name notes.
 * `bookId` nullable: NULL = global (matches in every book), non-null = book-scoped.
 */
export const glossaryEntries = sqliteTable("glossary_entries", {
	id: text("id").primaryKey(),
	bookId: text("book_id"), // null = global
	label: text("label").notNull(),
	notes: text("notes"),
	color: text("color").notNull(),
	// Per-entry override: when true, the entry still tracks tap targets but no
	// marker (avatar) is rendered. The global `readerGlossaryUnderline` setting
	// still gates the whole feature; this only narrows the visual within "on" mode.
	hideMarker: integer("hide_marker", { mode: "boolean" }).notNull().default(false),
	/** A square picture (base64 data URL) drawn instead of the initials avatar. */
	image: text("image"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type GlossaryEntry = typeof glossaryEntries.$inferSelect;
export type NewGlossaryEntry = typeof glossaryEntries.$inferInsert;

export type Series = typeof series.$inferSelect;
export type NewSeries = typeof series.$inferInsert;

/**
 * Reading sessions: one row per in-app sitting (RSVP, scroll, page, or listening to read aloud).
 * Deleted rows are hard-deleted here; their tombstones live on the server only.
 * ESP32 reading is NOT tracked here (no clock, would double-count via position sync).
 *
 * `bookId` is intentionally not a FK: rows must outlive the book for all-time totals.
 * `wpmAvg` is the dial on RSVP rows, not a measured rate; on scroll and page it
 * is the sitting's own rate (null past the credit ceiling), and null on listen rows.
 * Measured speeds come from wordsRead / durationMs (the core speed model).
 */
export const readingSessions = sqliteTable("reading_sessions", {
	id: text("id").primaryKey(), // random hex, generated client-side
	bookId: text("book_id").notNull(),
	mode: text("mode").$type<ReadingMode>().notNull(),
	startedAt: integer("started_at").notNull(), // epoch ms
	endedAt: integer("ended_at").notNull(), // epoch ms
	durationMs: integer("duration_ms").notNull(), // ended - started - paused
	wordsRead: integer("words_read").notNull(),
	startWord: integer("start_word").$type<WordPosition>().notNull(),
	endWord: integer("end_word").$type<WordPosition>().notNull(),
	// Highest word actually read this sitting, unlike endWord which a jump or moving back sets.
	// Null on rows from before it existed.
	furthestWord: integer("furthest_word").$type<WordPosition>(),
	wpmAvg: integer("wpm_avg"),
	// Reader font size, or the RSVP word size; null on listen rows and rows from before it existed.
	fontSize: integer("font_size"),
	// wpm per full SEGMENT_MS of active reading, in order; null when the sitting has no full segment.
	segmentWpm: text("segment_wpm", { mode: "json" }).$type<number[]>(),
	updatedAt: integer("updated_at").notNull(), // for last-write-wins sync
});

export type ReadingSession = typeof readingSessions.$inferSelect;
export type NewReadingSession = typeof readingSessions.$inferInsert;

/**
 * Per-book reading goals. Own table rather than columns on `books` so a goal
 * edit never moves the book's revisions. At most one active, non-deleted goal
 * per book; the query layer keeps that invariant (see queries/reading-goals.ts).
 *
 * `targetDate` and `planStartDate` are local calendar dates (`YYYY-MM-DD`).
 * `planStartDate`/`planStartWord` are the baseline of the plan line and move on
 * a replan; `startedAt`/`startWord` are where the goal began and never move.
 * `carriedDaysMet` holds the days met under the parameters before the last replan.
 */
export const readingGoals = sqliteTable(
	"reading_goals",
	{
		id: text("id").primaryKey(),
		bookId: text("book_id").notNull(),
		mode: text("mode").$type<ReadingGoalMode>().notNull(),
		status: text("status").$type<ReadingGoalStatus>().notNull().default("active"),
		startedAt: integer("started_at").notNull(),
		startWord: integer("start_word").$type<WordPosition>().notNull(),
		planStartDate: text("plan_start_date").notNull(),
		planStartWord: integer("plan_start_word").$type<WordPosition>().notNull(),
		targetDate: text("target_date").notNull(),
		dailyPercent: real("daily_percent").notNull(),
		/** A minute goal's minutes a day: a pace goal that counts active reading time. */
		dailyMinutes: real("daily_minutes"),
		carriedDaysMet: integer("carried_days_met").notNull().default(0),
		completedAt: integer("completed_at"),
		/** Local time of day for a daily reminder, "HH:MM"; null = no reminder. */
		reminderTime: text("reminder_time"),
		deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [
		check("reading_goals_mode_check", sql`${t.mode} IN ('deadline', 'pace')`),
		check("reading_goals_status_check", sql`${t.status} IN ('active', 'completed', 'abandoned')`),
	],
);

export type ReadingGoal = typeof readingGoals.$inferSelect;
export type NewReadingGoal = typeof readingGoals.$inferInsert;

/**
 * A bookmark marks one word. Tombstoned on delete (`deleted`) so the delete
 * syncs; the pull hard-deletes the row once the server holds the tombstone.
 */
export const bookmarks = sqliteTable("bookmarks", {
	id: text("id").primaryKey(),
	bookId: text("book_id").notNull(),
	word: integer("word").$type<WordPosition>().notNull(),
	label: text("label"),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type Bookmark = typeof bookmarks.$inferSelect;

export type PageMarkKind = "pen" | "highlighter" | "rect" | "ellipse" | "arrow" | "text";
export type PageMarkColor = "yellow" | "green" | "blue" | "pink";
export type PageMarkWidth = "thin" | "medium" | "thick";

/**
 * A mark drawn on a page of a page book or PDF. `geom` is JSON in the unturned page's
 * units, 0..10000 both ways, so it stays put at any zoom, fit or rotation. Undo tombstones
 * it (`deleted`) and redo lifts the tombstone. `pushedAt` is the `updatedAt` the server
 * last took, so a push sends only marks changed since.
 */
export const pageMarks = sqliteTable(
	"page_marks",
	{
		id: text("id").primaryKey(),
		bookId: text("book_id").notNull(),
		page: integer("page").notNull(),
		kind: text("kind").$type<PageMarkKind>().notNull(),
		color: text("color").$type<PageMarkColor>().notNull(),
		width: text("width").$type<PageMarkWidth>().notNull(),
		geom: text("geom").notNull(),
		text: text("text"),
		deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		pushedAt: integer("pushed_at"),
	},
	(t) => [index("page_marks_book_page_idx").on(t.bookId, t.page)],
);

export type PageMarkSyncRow = typeof pageMarks.$inferSelect;
/** A mark as the reader draws it; whether it has been pushed is sync's own business. */
export type PageMarkRow = Omit<PageMarkSyncRow, "pushedAt">;

/**
 * A theme the user made or imported: four colours, the rest derived. `id` carries the
 * `custom:` prefix the settings' theme columns name it by. Delete tombstones it (`deleted`),
 * so Undo can lift the tombstone and a later sync can carry the delete.
 */
export const customThemes = sqliteTable("custom_themes", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	mode: text("mode").$type<ThemeSide>().notNull(),
	background: text("background").notNull(),
	foreground: text("foreground").notNull(),
	surface: text("surface").notNull(),
	accent: text("accent").notNull(),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type CustomThemeRow = typeof customThemes.$inferSelect;

/**
 * An ambience mix kept under a name; `mix` is JSON, see `parseAmbienceMix`. Delete tombstones
 * it, as with a custom theme.
 */
export const savedMixes = sqliteTable("saved_mixes", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	mix: text("mix").notNull(),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type SavedMixRow = typeof savedMixes.$inferSelect;

/**
 * A reader font the user added from a file, device-only. `id` is the sha256 of the bytes,
 * so adding the same file twice keeps one; `data` is the file as base64.
 */
export const customFonts = sqliteTable("custom_fonts", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	format: text("format").$type<CustomFontFormat>().notNull(),
	data: text("data").notNull(),
	createdAt: integer("created_at").notNull(),
});

export type CustomFontFormat = "ttf" | "otf" | "woff2";
export type CustomFontRow = typeof customFonts.$inferSelect;

/**
 * Device-only, never synced: a StarDict dictionary the user added. The words
 * live in `dictionary_words`, the definitions in the stored `.dict`/`.dict.dz`
 * file named in `files`. A row still `importing` or `removing` at start-up is a
 * crashed import or removal and is removed with its words and files.
 */
export const dictionaries = sqliteTable("dictionaries", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	sourceLang: text("source_lang"),
	sortOrder: integer("sort_order").notNull(),
	enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
	status: text("status").$type<DictionaryStatus>().notNull().default("importing"),
	wordCount: integer("word_count").notNull(),
	bytes: integer("bytes").notNull(),
	ifoMeta: text("ifo_meta", { mode: "json" }).$type<DictionaryIfoMeta>().notNull(),
	files: text("files", { mode: "json" }).$type<DictionaryFiles>().notNull(),
	createdAt: integer("created_at").notNull(),
	/** What `dictionary_words` rows point at: an integer keeps millions of rows and their indexes small. */
	wordsKey: integer("words_key").notNull().unique(),
});

export type DictionaryStatus = "importing" | "ready" | "removing";
export type DictionaryIfoMeta = {
	version: string;
	sameTypeSequence: string | null;
	author: string | null;
	description: string | null;
	website: string | null;
	date: string | null;
};
/** The stored definitions file; `dictzip` is set when it is a random-access `.dict.dz`. */
export type DictionaryFiles = { dict: string; dictzip: boolean; dictBytes: number };
export type DictionaryRow = typeof dictionaries.$inferSelect;

/**
 * One headword or synonym of a dictionary. `key` is the folded form a lookup
 * matches on; `word` is the headword as written, null when it equals `key`.
 * A synonym row points at its headword's definition.
 */
export const dictionaryWords = sqliteTable(
	"dictionary_words",
	{
		dictionaryKey: integer("dictionary_key").notNull(),
		key: text("key").notNull(),
		word: text("word"),
		offset: integer("offset").notNull(),
		size: integer("size").notNull(),
	},
	(t) => [
		index("dictionary_words_key_idx").on(t.key, t.dictionaryKey),
		index("dictionary_words_dictionary_idx").on(t.dictionaryKey),
	],
);

/**
 * A title saved from Explore without importing it. `ref` is what the import
 * takes: a catalog id or a series URL. Tombstoned on delete (`deleted`) so the
 * delete syncs; the pull hard-deletes the row once the server holds the tombstone.
 */
export const wishlist = sqliteTable("wishlist", {
	id: text("id").primaryKey(),
	kind: text("kind").$type<WishlistKind>().notNull(),
	ref: text("ref").notNull(),
	title: text("title").notNull(),
	author: text("author"),
	coverUrl: text("cover_url"),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type WishlistItem = typeof wishlist.$inferSelect;

/**
 * A storage connection (S3-compatible bucket or OPDS catalog) as every device
 * of the account lists it. The address, bucket and keys of the connection live
 * only in the secure store of the device that set it up (services/connectors).
 * Tombstoned on delete so the removal syncs.
 */
export const connectors = sqliteTable("connectors", {
	id: text("id").primaryKey(),
	kind: text("kind").$type<ConnectorKind>().notNull(),
	label: text("label").notNull(),
	displayHost: text("display_host").notNull(),
	plainHttp: integer("plain_http", { mode: "boolean" }).notNull().default(false),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
	/** The account that shared it, server-attested at receive; set once, never cleared. */
	sharedBy: text("shared_by"),
	/** The sender's own id for it; the receiver's row has an id of its own. */
	sharedByConnectorId: text("shared_by_connector_id"),
	sharedByName: text("shared_by_name"),
});

export type ConnectorRow = typeof connectors.$inferSelect;

/**
 * Files in the user's storage a watched folder skips: a book deleted here or
 * pulled as deleted (also when this device never had it), or a file that
 * linked to another book. Device-local, never synced.
 */
export const droppedSources = sqliteTable(
	"dropped_sources",
	{
		connectorId: text("connector_id").notNull(),
		sourcePath: text("source_path").notNull(),
	},
	(t) => [primaryKey({ columns: [t.connectorId, t.sourcePath] })],
);

/**
 * One speed test result. `rsvpWpm` is null when the test ended after its read
 * round. Never tombstoned locally: "Delete reading stats" tombstones them on the
 * server and drops the local rows.
 */
export const speedTests = sqliteTable("speed_tests", {
	id: text("id").primaryKey(),
	readingWpm: integer("reading_wpm").notNull(),
	rsvpWpm: integer("rsvp_wpm"),
	passageId: text("passage_id").notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type SpeedTestRow = typeof speedTests.$inferSelect;

/**
 * Manual collections. Tombstoned on delete (`deleted`) so the delete syncs;
 * tombstones stay and are pushed with every sync. `sortOrder` is fractional so a
 * move writes one row.
 */
export const collections = sqliteTable("collections", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	sortOrder: real("sort_order").notNull(),
	/** Members read in sequence: by `seriesIndex`, then `position`. */
	ordered: integer("ordered", { mode: "boolean" }).notNull().default(false),
	/** Set on a series collection (normalizeSeriesKey); its id is derived from it. */
	seriesKey: text("series_key"),
	/** Its own group-by and columns as JSON (pages/library/shelf-view.ts); null follows the device. */
	view: text("view"),
	/** "card": the library root shows one card for it and hides its books there. Null, or a
	 *  value from a newer build, is a shelf; the raw value is kept so it syncs back unchanged. */
	display: text("display"),
	description: text("description"),
	/** The member whose cover is the picture; ignored once it leaves the collection. */
	coverBookId: text("cover_book_id"),
	/** A custom picture, re-encoded as a data URL; wins over `coverBookId`. */
	coverImage: text("cover_image"),
	/** The storage folder it was made from, as a pair; found again by it, not by its name. */
	sourceConnectorId: text("source_connector_id"),
	sourcePath: text("source_path"),
	/** New files in that folder join it when the app opens or the library Sync button is tapped. */
	watched: integer("watched", { mode: "boolean" }).notNull().default(false),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * One row per (collection, book), merged newest-wins per row, so two devices
 * adding different books both keep theirs. Nothing is written when a book is
 * deleted: every read joins live books instead (queries/collections.ts).
 */
export const collectionBooks = sqliteTable(
	"collection_books",
	{
		collectionId: text("collection_id").notNull(),
		bookId: text("book_id").notNull(),
		seriesIndex: real("series_index"),
		/** Manual order among members with the same (or no) `seriesIndex`. */
		position: real("position"),
		deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.collectionId, t.bookId] })],
);

/**
 * A place in a collection for a book the library does not have (`SyncCollectionEntrySchema`).
 * Tombstoned with `linkedBookId` once a matching book takes its place.
 */
export const collectionEntries = sqliteTable(
	"collection_entries",
	{
		id: text("id").primaryKey(),
		collectionId: text("collection_id").notNull(),
		title: text("title").notNull(),
		author: text("author"),
		bookSeriesName: text("book_series_name"),
		bookSeriesNumber: real("book_series_number"),
		bookSeriesVolume: text("book_series_volume"),
		seriesIndex: real("series_index"),
		position: real("position"),
		sourceSha256: text("source_sha256"),
		linkedBookId: text("linked_book_id"),
		deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [index("collection_entries_collection_idx").on(t.collectionId)],
);

/**
 * Saved filters. `conditions` is a condition tree as JSON (pages/library/condition-tree.ts),
 * kept as text so a tree from a newer client is stored and pushed back unchanged.
 * Tombstoned on delete like collections.
 */
export const smartShelves = sqliteTable("smart_shelves", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	conditions: text("conditions").notNull(),
	pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
	sortOrder: real("sort_order").notNull(),
	/** As on collections. */
	view: text("view"),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type SmartShelf = typeof smartShelves.$inferSelect;
export type Collection = typeof collections.$inferSelect;
export type CollectionBook = typeof collectionBooks.$inferSelect;
export type CollectionEntry = typeof collectionEntries.$inferSelect;
export type BookPageMap = typeof bookPageMaps.$inferSelect;
export type OriginalUpload = typeof originalUploads.$inferSelect;
