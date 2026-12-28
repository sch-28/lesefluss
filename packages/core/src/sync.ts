import { z } from "zod";
import { isAmbienceMixJson, savedMixNameSchema } from "./ambience";
import { MAX_SYNCED_MARKUP_CHARS } from "./book-format";
import {
	type BookRevisionMap,
	BookRevisionMapSchema,
	FIRST_CONTENT_REV,
	MAX_CONTENT_REV,
} from "./book-revisions";
import { BOOK_STATUSES } from "./books";
import { isDayKey } from "./day-key";
import { PageOptionsSchema, pageBookEntryIssue, SYNCED_ORIGINAL_FORMATS } from "./page-files";
import { READING_MODES } from "./reading-credit";
import {
	MAX_GOAL_DAILY_MINUTES,
	MAX_GOAL_DAILY_PERCENT,
	MIN_GOAL_DAILY_MINUTES,
	MIN_GOAL_DAILY_PERCENT,
	READING_GOAL_MODES,
	READING_GOAL_STATUSES,
	REMINDER_TIME_REGEX,
} from "./reading-goal";
import {
	HEX_COLOR_REGEX,
	READER_THEMES,
	SETTING_CONSTRAINTS,
	SYNCED_SETTING_KEYS,
} from "./settings";
import { SPEED_WINDOWS } from "./speed-model";
import { SHA256_HEX } from "./sync-blobs";
import {
	CUSTOM_THEME_ID_REGEX,
	customThemeColorsSchema,
	customThemeNameSchema,
	THEME_ID_REGEX,
	themeSideSchema,
} from "./theme-file";
import { SUPPORTED_TOKENIZER_VERSIONS } from "./tokenizer";

/**
 * Max plain-text content size (UTF-8 bytes) a book may have to be eligible for
 * cloud sync. Larger books stay **local-only**: their `content` (and the
 * ~1.5-2x larger wordIndex) would blow the Capacitor bridge marshalling on the
 * client and the request-body limit on the server. Single source of truth for
 * the client exclusion filter, the server Zod cap, and the UI warning.
 */
export const MAX_SYNCED_CONTENT_BYTES = 20_000_000;

/**
 * Caps on the blobs a book carries. Exported because the client has to enforce
 * them before it builds a payload: the server validates a push in one pass and
 * rejects all of it, so a single oversized cover would stop books, highlights,
 * glossary and settings from syncing at all.
 */
export const MAX_SYNCED_COVER_CHARS = 5_000_000;
export const MAX_SYNCED_JSON_CHARS = 500_000;

/**
 * Whether a book participates in cloud sync. Oversized books are local-only.
 * Tombstones always sync so deletions propagate regardless of size.
 */
export function isSyncEligible(book: { size: number; deleted?: boolean | null }): boolean {
	return Boolean(book.deleted) || book.size <= MAX_SYNCED_CONTENT_BYTES;
}

// ---------------------------------------------------------------------------
// Zod schemas - runtime validation on server, type source-of-truth for both apps
// ---------------------------------------------------------------------------

/** Longest book-level series name. The EPUB importer caps at the same length. */
export const BOOK_SERIES_NAME_MAX = 200;
/** Highest book-level series number. */
export const BOOK_SERIES_INDEX_MAX = 100_000;
export const CONNECTOR_ID_PATTERN = /^[0-9a-f]{8,32}$/;

/** Longest `sourcePath`: an S3 key is at most 1024 bytes, an OPDS entry id plus its link a little more. */
export const BOOK_SOURCE_PATH_MAX = 2048;

/** A place inside a storage connection, never an address, which could carry a key. */
const storagePath = () =>
	z
		.string()
		.max(BOOK_SOURCE_PATH_MAX)
		.refine((path) => !path.includes("://"), "A path, not an address");
/** Longest series volume ("1963", "2"); ComicRack's own values are a year or a short number. */
export const BOOK_SERIES_VOLUME_MAX = 20;
/** Longest book description; an importer caps a file's own blurb at the same length. */
export const BOOK_DESCRIPTION_MAX = 20_000;

/** A Postgres `integer` column: larger values would fail the insert instead of the parse. */
const pgInt = () => z.number().int().nonnegative().max(2_147_483_647);

/**
 * A custom collection picture as the client re-encoded it: a base64 WebP,
 * JPEG or PNG data URL whose bytes start as its type says. Never SVG.
 */
export const COLLECTION_COVER_MAX_CHARS = 64_000;
const COVER_DATA_URL = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isCollectionCoverImage(value: string): boolean {
	return isInlineImage(value, COLLECTION_COVER_MAX_CHARS);
}

/** A book cover the reader picked, encoded like a collection picture. */
export const BOOK_CUSTOM_COVER_MAX_CHARS = COLLECTION_COVER_MAX_CHARS;

/** A glossary entry's picture: a small square, a few KB once re-encoded. */
export const GLOSSARY_IMAGE_MAX_CHARS = 16_000;

/**
 * A base64 WebP, JPEG or PNG data URL of at most `maxChars` whose bytes start
 * as its type says. Never SVG.
 */
export function isInlineImage(value: string, maxChars: number): boolean {
	if (value.length > maxChars) return false;
	const match = COVER_DATA_URL.exec(value);
	if (!match) return false;
	let head: string;
	try {
		head = atob(value.slice(value.indexOf(",") + 1, value.indexOf(",") + 17));
	} catch {
		return false;
	}
	if (match[1] === "png") return head.startsWith("\x89PNG");
	if (match[1] === "jpeg") return head.startsWith("\xff\xd8\xff");
	return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
}

const inlineImage = (maxChars: number) =>
	z
		.string()
		.max(maxChars)
		.refine((value) => isInlineImage(value, maxChars), "Not an image");

/** A book entry's fields, without the page-book shape check: a backup restores a
 *  malformed page book rather than losing it, and the push then leaves it out. */
export const SyncBookFieldsSchema = z.object({
	bookId: z.string().regex(/^[0-9a-f]{8}$/),
	title: z.string().max(500),
	author: z.string().max(200).nullable(),
	fileSize: pgInt().nullable(),
	wordCount: pgInt().nullable(),
	wordPosition: z.number().int().nonnegative(),
	content: z.string().max(MAX_SYNCED_CONTENT_BYTES).nullable().optional(), // full plain text - only sent for new books
	coverImage: z.string().max(MAX_SYNCED_COVER_CHARS).nullable().optional(), // base64 cover - only sent for new books
	chapters: z.string().max(MAX_SYNCED_JSON_CHARS).nullable().optional(), // JSON chapters - only sent for new books
	linkRanges: z.string().max(MAX_SYNCED_JSON_CHARS).nullable().optional(), // JSON external hyperlinks - only sent for new books
	// Serialized BookMarkup of this content's revision; only with BOOK_FORMAT_CAPABILITY.
	markup: z.string().max(MAX_SYNCED_MARKUP_CHARS).nullable().optional(),
	source: z.string().max(50).nullable().optional(), // 'gutenberg' | 'standard_ebooks' | 'url' | null
	catalogId: z.string().max(200).nullable().optional(), // e.g. 'gutenberg:1342'
	sourceUrl: z.string().max(2000).nullable().optional(), // original URL for source='url' imports
	// Where in the user's own storage the book's file is kept: the connection id and a
	// place inside it, never an address, which could carry a key. Optional for 2.2 clients.
	sourceConnectorId: z.string().regex(CONNECTOR_ID_PATTERN).nullable().optional(),
	sourcePath: storagePath().nullable().optional(),
	/**
	 * Revision of the pair above, Unix ms, sent only to a server with
	 * PLACE_MOVES_CAPABILITY: a newer one re-points the pair, a null pair included.
	 */
	placeUpdatedAt: z.number().int().nonnegative().max(8.64e15).nullable().optional(),
	// Optional so clients that pre-date the field still validate; absent means
	// "unknown", not "never finished".
	finishedAt: z.number().int().nonnegative().nullable().optional(),
	/**
	 * Revision of `finishedAt`, Unix ms: when the reader finished the book or
	 * marked it (not) finished. A newer revision wins, a null `finishedAt` with
	 * it included. Absent marks a client that pre-dates the stored finish: the
	 * server then finishes its book by the legacy position rule.
	 */
	finishedUpdatedAt: z.number().int().nonnegative().nullable().optional(),
	// When the book entered the reader's library. Travels so a restored library
	// keeps its real add dates instead of inheriting the pushing device's clock.
	// Optional for the same reason as `finishedAt`: absent means the client has
	// no such field, not that the book has no add date.
	addedAt: z.number().int().nonnegative().nullable().optional(),
	// Start of the book's first real sitting (see sharedStatus()). Earliest wins on
	// merge; optional for the same reason as `finishedAt`.
	firstSittingAt: z.number().int().nonnegative().nullable().optional(),
	// Tokenizer the book's word positions are counted by (TokenizerVersion). It
	// belongs to `content` and changes only with it. Optional: a client that
	// pre-dates the field omits it, read as 1.
	// Only versions this server can count: an unknown one would sit hidden from
	// every client yet still use quota and travel through shares.
	tokenizerVersion: z
		.number()
		.int()
		.refine((v) => (SUPPORTED_TOKENIZER_VERSIONS as readonly number[]).includes(v))
		.optional(),
	// Content revision (see book-revisions.ts): past the first, text and tokenizer
	// version are fixed per (origin, contentRev). Optional: a client that
	// pre-dates the field omits it, read as FIRST_CONTENT_REV.
	contentRev: z.number().int().min(FIRST_CONTENT_REV).max(MAX_CONTENT_REV).optional(),
	// Proves which text a `contentRev` past the first means when the entry
	// carries no content: `revisionContentHash` of its text and tokenizer version.
	// Without it, or with a hash the server has not recorded for that revision,
	// the entry's anchors are not stored (see SyncPushStamps).
	contentHash: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional(),
	// Pushed with content of a new revision: how the previous revision's word
	// positions land in it. Ignored once the server knows that revision.
	revisionMap: BookRevisionMapSchema.optional(),
	// Reader-editable metadata. All optional for the same reason as `finishedAt`:
	// an older client omits them entirely, and absent must not read as "cleared".
	description: z.string().max(BOOK_DESCRIPTION_MAX).nullable().optional(),
	language: z.string().max(35).nullable().optional(), // BCP 47 tag
	// Explicit shelf. Null means "derive from progress" (see bookStatus()).
	status: z.enum(BOOK_STATUSES).nullable().optional(),
	// Half-stars, so 1..10 where 7 is three and a half. See RATING_MAX.
	rating: z.number().int().min(1).max(10).nullable().optional(),
	review: z.string().max(20_000).nullable().optional(),
	tags: z.string().max(2000).nullable().optional(), // JSON: ["scifi","favorites"]
	/**
	 * Keep this book off the reader's social profile and out of its stats. Rides
	 * the metadata revision like the fields above, but merges on its own: a
	 * client that pre-dates it omits it, and absent must never read as false.
	 */
	hideFromProfile: z.boolean().optional(),
	/**
	 * Revision of the reader-editable fields, Unix ms. Separate from `updatedAt`,
	 * which every released client reads as the reading position's revision and
	 * must therefore keep meaning exactly that. Optional: a client that pre-dates
	 * the field omits it, and the merge falls back to `updatedAt`.
	 */
	metadataUpdatedAt: z.number().int().nonnegative().nullable().optional(),
	/**
	 * Book-level series ("Foundation" #2.5), unrelated to the serial `seriesId`
	 * below. Merges on its own revision, `seriesUpdatedAt`, so an edit in the
	 * metadata group never undoes it. Optional with no default: a client that
	 * pre-dates the fields omits them, and the server then keeps its own.
	 */
	seriesName: z.string().max(BOOK_SERIES_NAME_MAX).nullable().optional(),
	seriesIndex: z.number().nonnegative().max(BOOK_SERIES_INDEX_MAX).nullable().optional(),
	/** The series volume a comic names (ComicInfo `Volume`); merges with the series fields. */
	seriesVolume: z.string().max(BOOK_SERIES_VOLUME_MAX).nullable().optional(),
	seriesUpdatedAt: z.number().int().nonnegative().nullable().optional(),
	// Serial chapter membership (null for standalone books)
	seriesId: z
		.string()
		.regex(/^[0-9a-f]{8}$/)
		.nullable()
		.optional(),
	chapterIndex: z.number().int().nonnegative().nullable().optional(),
	chapterSourceUrl: z.string().max(2000).nullable().optional(),
	chapterStatus: z.enum(["pending", "fetched", "locked", "error"]).optional().default("fetched"),
	/**
	 * What `wordPosition` and `wordCount` count (PositionUnit). Only with
	 * PAGE_BOOKS_CAPABILITY. Optional: absent from a client that pre-dates it,
	 * read as "word", and a stored "page" never turns back into words.
	 */
	positionUnit: z.enum(["word", "page"]).optional(),
	/** SHA-256 of the file the book was imported from; set once, never changed. */
	sourceSha256: z.string().regex(SHA256_HEX).nullable().optional(),
	/** Extension of the kept original file. */
	originalFormat: z.enum(SYNCED_ORIGINAL_FORMATS).nullable().optional(),
	/** Merged on `pageOptionsUpdatedAt`, never on the position revision. */
	pageOptions: PageOptionsSchema.nullable().optional(),
	pageOptionsUpdatedAt: z.number().int().nonnegative().max(8.64e15).nullable().optional(),
	/**
	 * A cover the reader picked, shown instead of the file's `coverImage`; null
	 * once reset. Merged on `customCoverUpdatedAt` alone. Optional: a client
	 * without the field sends neither, and the stored cover stays.
	 */
	customCover: inlineImage(BOOK_CUSTOM_COVER_MAX_CHARS).nullable().optional(),
	customCoverUpdatedAt: z.number().int().nonnegative().max(8.64e15).nullable().optional(),
	/**
	 * On a page book's tombstone only: the live page book of the same file it was
	 * merged into. A device that still holds this book carries its progress there
	 * before deleting it. The server keeps it only for a target it verified.
	 */
	mergedInto: z
		.string()
		.regex(/^[0-9a-f]{8}$/)
		.nullable()
		.optional(),
	deleted: z.boolean().optional().default(false), // tombstone — sticky once true on server
	updatedAt: z.number().int().nonnegative(), // Unix ms
});

export const SyncBookSchema = SyncBookFieldsSchema.superRefine((book, ctx) => {
	const issue = pageBookEntryIssue(book);
	if (issue) ctx.addIssue({ code: "custom", message: issue, path: ["positionUnit"] });
});

export const SyncSeriesSchema = z.object({
	seriesId: z.string().regex(/^[0-9a-f]{8}$/),
	title: z.string().max(500),
	author: z.string().max(200).nullable(),
	coverImage: z.string().max(5_000_000).nullable().optional(),
	description: z.string().max(20_000).nullable(),
	sourceUrl: z.string().max(2000),
	tocUrl: z.string().max(2000),
	provider: z.enum(["ao3", "scribblehub", "royalroad", "ffnet", "wuxiaworld", "rss"]),
	lastCheckedAt: z.number().int().nonnegative().nullable(),
	createdAt: z.number().int().nonnegative(),
	deleted: z.boolean().optional().default(false),
	updatedAt: z.number().int().nonnegative(),
});

export const SyncSettingsSchema = z.object({
	wpm: z.number().int().min(SETTING_CONSTRAINTS.WPM.min).max(SETTING_CONSTRAINTS.WPM.max),
	delayComma: z
		.number()
		.min(SETTING_CONSTRAINTS.DELAY_COMMA.min)
		.max(SETTING_CONSTRAINTS.DELAY_COMMA.max),
	delayPeriod: z
		.number()
		.min(SETTING_CONSTRAINTS.DELAY_PERIOD.min)
		.max(SETTING_CONSTRAINTS.DELAY_PERIOD.max),
	accelStart: z
		.number()
		.min(SETTING_CONSTRAINTS.ACCEL_START.min)
		.max(SETTING_CONSTRAINTS.ACCEL_START.max),
	accelRate: z
		.number()
		.min(SETTING_CONSTRAINTS.ACCEL_RATE.min)
		.max(SETTING_CONSTRAINTS.ACCEL_RATE.max),
	xOffset: z
		.number()
		.int()
		.min(SETTING_CONSTRAINTS.X_OFFSET.min)
		.max(SETTING_CONSTRAINTS.X_OFFSET.max),
	focalLetterColor: z.custom<`#${string}`>(
		(value) => typeof value === "string" && HEX_COLOR_REGEX.test(value),
	),
	wordOffset: z
		.number()
		.int()
		.min(SETTING_CONSTRAINTS.WORD_OFFSET.min)
		.max(SETTING_CONSTRAINTS.WORD_OFFSET.max),
	readerTheme: z.enum(READER_THEMES),
	// No default: a backup or server from before theme sync must not reset a device's pick.
	themeLight: z.string().regex(THEME_ID_REGEX).optional(),
	themeDark: z.string().regex(THEME_ID_REGEX).optional(),
	readerFontSize: z
		.number()
		.int()
		.min(SETTING_CONSTRAINTS.READER_FONT_SIZE.min)
		.max(SETTING_CONSTRAINTS.READER_FONT_SIZE.max),
	readerFontFamily: z.enum(["sans", "serif", "atkinson", "opendyslexic", "literata"]),
	readerBold: z.boolean(),
	readerTextAlign: z.enum(["left", "justify"]),
	// Optional: a backup or server from before the switch keeps the device's choice.
	readerHyphenation: z.boolean().nullable().optional(),
	readerRuler: z.boolean(),
	readerRulerLines: z
		.number()
		.int()
		.min(SETTING_CONSTRAINTS.READER_RULER_LINES.min)
		.max(SETTING_CONSTRAINTS.READER_RULER_LINES.max),
	readerLineSpacing: z
		.number()
		.min(SETTING_CONSTRAINTS.READER_LINE_SPACING.min)
		.max(SETTING_CONSTRAINTS.READER_LINE_SPACING.max),
	readerMargin: z
		.number()
		.int()
		.min(SETTING_CONSTRAINTS.READER_MARGIN.min)
		.max(SETTING_CONSTRAINTS.READER_MARGIN.max),
	readerLetterSpacing: z
		.number()
		.min(SETTING_CONSTRAINTS.READER_LETTER_SPACING.min)
		.max(SETTING_CONSTRAINTS.READER_LETTER_SPACING.max),
	readerWordSpacing: z
		.number()
		.min(SETTING_CONSTRAINTS.READER_WORD_SPACING.min)
		.max(SETTING_CONSTRAINTS.READER_WORD_SPACING.max),
	readerParagraphSpacing: z
		.number()
		.min(SETTING_CONSTRAINTS.READER_PARAGRAPH_SPACING.min)
		.max(SETTING_CONSTRAINTS.READER_PARAGRAPH_SPACING.max),
	showReadingTime: z.boolean(),
	showLiveWpm: z.boolean(),
	speedWindow: z.enum(SPEED_WINDOWS),
	readerActiveWordUnderline: z.boolean().optional().default(true),
	readerGlossaryUnderline: z.boolean().optional().default(true),
	defaultReaderMode: z.enum(["scroll", "rsvp"]),
	paginationStyle: z.enum(["scroll", "page"]),
	// Optional: a backup or server from before ambient sound keeps the device's mix.
	ambienceMix: z.custom<string>(isAmbienceMixJson).optional(),
	updatedAt: z.number().int().nonnegative(),
});

type SyncedSettingKey = (typeof SYNCED_SETTING_KEYS)[number];

/** A pushed settings row as the server stores it: only the fields it could validate. */
export type SyncSettingsPush = Partial<Pick<SyncSettings, SyncedSettingKey>> &
	Pick<SyncSettings, "updatedAt">;

/**
 * How the server reads pushed settings. A client newer than the server may send
 * a value this schema does not know yet, and a client older than a field omits
 * it. Both drop just that field, so the stored value survives and the rest of
 * the push still applies. `SyncSettingsSchema`'s defaults must not run here:
 * they would overwrite a value set by a newer device.
 */
const SyncSettingsPushSchema = z
	.looseObject({ updatedAt: SyncSettingsSchema.shape.updatedAt })
	.transform((raw): SyncSettingsPush => {
		const fields: Partial<Record<SyncedSettingKey, unknown>> & { updatedAt: number } = {
			updatedAt: raw.updatedAt,
		};
		for (const key of SYNCED_SETTING_KEYS) {
			if (raw[key] === undefined) continue;
			const parsed = SyncSettingsSchema.shape[key].safeParse(raw[key]);
			if (parsed.success) fields[key] = parsed.data;
		}
		return fields as SyncSettingsPush;
	});

export const SyncHighlightSchema = z
	.object({
		highlightId: z.string().min(1).max(64),
		bookId: z.string().regex(/^[0-9a-f]{8}$/),
		startWord: z.number().int().nonnegative(),
		startCharInWord: z.number().int().nonnegative(),
		endWord: z.number().int().nonnegative(),
		endCharInWord: z.number().int().nonnegative(),
		color: z.enum(["yellow", "blue", "orange", "pink"]),
		note: z.string().max(2000).nullable(),
		text: z.string().max(5000).nullable().optional(),
		deleted: z.boolean(),
		createdAt: z.number().int().nonnegative(),
		updatedAt: z.number().int().nonnegative(),
	})
	.refine((d) => d.endWord >= d.startWord, {
		message: "endWord must be >= startWord",
	});

export const SyncGlossaryEntrySchema = z.object({
	entryId: z.string().min(1).max(64),
	// Nullable: null = global entry (matches in every book), non-null = book-scoped
	bookId: z
		.string()
		.regex(/^[0-9a-f]{8}$/)
		.nullable(),
	label: z.string().min(1).max(200),
	notes: z.string().max(5000).nullable(),
	color: z.string().max(32),
	// Optional for backwards compat with clients that pre-date the field; absent → false.
	hideMarker: z.boolean().optional().default(false),
	/** The entry's picture, null when it has none. Absent from an older client: the stored one stays. */
	image: inlineImage(GLOSSARY_IMAGE_MAX_CHARS).nullable().optional(),
	deleted: z.boolean(),
	createdAt: z.number().int().nonnegative(),
	updatedAt: z.number().int().nonnegative(),
});

export const SyncReadingSessionSchema = z
	.object({
		sessionId: z.string().min(1).max(64),
		bookId: z.string().regex(/^[0-9a-f]{8}$/),
		mode: z.enum(READING_MODES),
		startedAt: z.number().int().nonnegative(),
		endedAt: z.number().int().nonnegative(),
		durationMs: z.number().int().nonnegative(),
		wordsRead: z.number().int().nonnegative(),
		startWord: pgInt(),
		endWord: pgInt(),
		// Highest word read in the sitting. Optional: clients from before it existed omit it.
		furthestWord: pgInt().nullable().optional(),
		// A slow scroll session legitimately rounds to 0 wpm.
		wpmAvg: z.number().int().nonnegative().nullable(),
		// Optional: clients from before these existed omit them, and the server keeps what it has.
		fontSize: z.number().int().min(1).max(500).nullable().optional(),
		segmentWpm: z.array(z.number().int().nonnegative().max(100_000)).max(200).nullable().optional(),
		updatedAt: z.number().int().nonnegative(),
	})
	.refine((d) => d.endedAt >= d.startedAt, {
		message: "endedAt must be >= startedAt",
	});

// Bounded to what Postgres `integer` and a JS Date hold: an out-of-range value
// passes validation but fails the insert, which aborts the whole push.
const epochMs = () => z.number().int().nonnegative().max(8.64e15);
const dayKey = () => z.string().refine(isDayKey, { message: "not a calendar date" });

export const SyncReadingGoalSchema = z.object({
	goalId: z.string().min(1).max(64),
	bookId: z.string().regex(/^[0-9a-f]{8}$/),
	mode: z.enum(READING_GOAL_MODES),
	status: z.enum(READING_GOAL_STATUSES),
	startedAt: epochMs(),
	startWord: pgInt(),
	planStartDate: dayKey(),
	planStartWord: pgInt(),
	targetDate: dayKey(),
	dailyPercent: z.number().min(MIN_GOAL_DAILY_PERCENT).max(MAX_GOAL_DAILY_PERCENT),
	/** A minute goal's minutes a day; null for a percent or date goal. Optional
	 *  on the wire: a client from before minute goals omits it. */
	dailyMinutes: z
		.number()
		.min(MIN_GOAL_DAILY_MINUTES)
		.max(MAX_GOAL_DAILY_MINUTES)
		.nullable()
		.optional(),
	carriedDaysMet: pgInt(),
	completedAt: epochMs().nullable(),
	reminderTime: z.string().regex(REMINDER_TIME_REGEX).nullable(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const COLLECTION_NAME_MAX = 100;
export const COLLECTION_DESCRIPTION_MAX = 2000;
/** How the library root shows a collection besides a shelf (null). */
export const COLLECTION_DISPLAYS = ["card"] as const;
export type CollectionDisplay = (typeof COLLECTION_DISPLAYS)[number];
export const COLLECTIONS_PUSH_MAX = 1000;
export const COLLECTION_BOOKS_PUSH_MAX = 50_000;

/** A collection's or smart shelf's own view (group-by and columns) as JSON. */
export const SHELF_VIEW_MAX = 2048;
/** Optional on the wire like `ordered`: a push without it leaves the stored view alone. */
const shelfView = () => z.string().min(2).max(SHELF_VIEW_MAX).nullable().optional();

const collectionCoverImage = () => inlineImage(COLLECTION_COVER_MAX_CHARS);

export const SyncCollectionSchema = z.object({
	collectionId: z.string().min(1).max(64),
	name: z.string().trim().min(1).max(COLLECTION_NAME_MAX),
	sortOrder: z.number(),
	/** Optional on the wire: a client from before series collections omits them, and the server keeps what it stores. */
	ordered: z.boolean().optional(),
	seriesKey: z.string().min(1).max(BOOK_SERIES_NAME_MAX).nullable().optional(),
	view: shelfView(),
	/** Optional like `view`: a client from before card collections omits both, and the stored values stay.
	 *  Any string, so a display a newer client adds does not fail an older client's pull; it reads as a shelf. */
	display: z.string().min(1).max(32).nullable().optional(),
	description: z.string().max(COLLECTION_DESCRIPTION_MAX).nullable().optional(),
	/** The member whose cover is the collection's picture; optional like `display`. */
	coverBookId: z
		.string()
		.regex(/^[0-9a-f]{8}$/)
		.nullable()
		.optional(),
	coverImage: collectionCoverImage().nullable().optional(),
	/**
	 * The folder in the user's storage this collection was made from, found
	 * again by it, and whether new files there join it. Sent only to a server
	 * with FOLDER_WATCH_CAPABILITY; absent keeps what is stored.
	 */
	sourceConnectorId: z.string().regex(CONNECTOR_ID_PATTERN).nullable().optional(),
	sourcePath: storagePath().nullable().optional(),
	watched: z.boolean().optional(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

/** One membership. `deleted` is a row value so a book removed and added again wins by `updatedAt`. */
export const SyncCollectionBookSchema = z.object({
	collectionId: z.string().min(1).max(64),
	bookId: z.string().regex(/^[0-9a-f]{8}$/),
	seriesIndex: z.number().nonnegative().max(BOOK_SERIES_INDEX_MAX).nullable().optional(),
	position: z.number().finite().nullable().optional(),
	deleted: z.boolean(),
	updatedAt: epochMs(),
});

export const COLLECTION_ENTRY_TITLE_MAX = 500;
export const COLLECTION_ENTRY_AUTHOR_MAX = 200;
export const COLLECTION_ENTRIES_PUSH_MAX = 5000;

/**
 * A place in a collection held for a book the library does not have. It turns
 * into a membership when a matching book arrives, by `sourceSha256` first,
 * else by series and number; the entry is then tombstoned with `linkedBookId`.
 * `bookSeriesName`, `bookSeriesNumber` and `bookSeriesVolume` are the book's own series, for the match;
 * `seriesIndex` and `position` are its place, as on a membership.
 */
export const SyncCollectionEntrySchema = z.object({
	// Hex like every id the app mints; an entry id never names a book or collection.
	entryId: z.string().regex(/^[0-9a-f]{8,32}$/),
	collectionId: z.string().min(1).max(64),
	title: z.string().trim().min(1).max(COLLECTION_ENTRY_TITLE_MAX),
	author: z.string().max(COLLECTION_ENTRY_AUTHOR_MAX).nullable().optional(),
	bookSeriesName: z.string().max(BOOK_SERIES_NAME_MAX).nullable().optional(),
	bookSeriesNumber: z.number().nonnegative().max(BOOK_SERIES_INDEX_MAX).nullable().optional(),
	bookSeriesVolume: z.string().max(BOOK_SERIES_VOLUME_MAX).nullable().optional(),
	seriesIndex: z.number().nonnegative().max(BOOK_SERIES_INDEX_MAX).nullable().optional(),
	position: z.number().finite().nullable().optional(),
	sourceSha256: z.string().regex(SHA256_HEX).nullable().optional(),
	linkedBookId: z
		.string()
		.regex(/^[0-9a-f]{8}$/)
		.nullable()
		.optional(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const SMART_SHELF_NAME_MAX = 100;
export const SMART_SHELVES_PUSH_MAX = 500;
export const SMART_SHELF_CONDITIONS_MAX = 16_384;

/** `conditions` is the condition tree as JSON, carried opaquely so a tree a newer
 *  client writes survives a round trip through an older one. */
export const SyncSmartShelfSchema = z.object({
	shelfId: z.string().min(1).max(64),
	name: z.string().trim().min(1).max(SMART_SHELF_NAME_MAX),
	conditions: z.string().min(2).max(SMART_SHELF_CONDITIONS_MAX),
	pinned: z.boolean(),
	sortOrder: z.number(),
	view: shelfView(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const BOOKMARK_LABEL_MAX = 200;
export const BOOKMARKS_PUSH_MAX = 5000;

export const SyncBookmarkSchema = z.object({
	bookmarkId: z.string().min(1).max(64),
	bookId: z.string().regex(/^[0-9a-f]{8}$/),
	word: pgInt(),
	label: z.string().max(BOOKMARK_LABEL_MAX).nullable(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const WISHLIST_PUSH_MAX = 5000;
export const WISHLIST_KINDS = ["catalog", "serial"] as const;
export type WishlistKind = (typeof WISHLIST_KINDS)[number];

// "gutenberg:1342", "se:mary-shelley/frankenstein"; never a URL, whose "//" follows the colon.
const CATALOG_ID = /^[a-z][a-z0-9_-]*:(?!\/)\S+$/;
const HTTP_URL = /^https?:\/\/\S+$/i;

export const WISHLIST_TITLE_MAX = 500;
export const WISHLIST_AUTHOR_MAX = 200;
export const WISHLIST_URL_MAX = 2000;

export function isWishlistCoverUrl(url: string): boolean {
	return url.length <= WISHLIST_URL_MAX && HTTP_URL.test(url);
}

/** `ref` is what the import takes: a catalog id ("gutenberg:1342") or a series URL. */
export const SyncWishlistItemSchema = z
	.object({
		itemId: z.string().min(1).max(64),
		kind: z.enum(WISHLIST_KINDS),
		ref: z.string().max(WISHLIST_URL_MAX),
		title: z.string().max(WISHLIST_TITLE_MAX),
		author: z.string().max(WISHLIST_AUTHOR_MAX).nullable(),
		coverUrl: z.string().max(WISHLIST_URL_MAX).regex(HTTP_URL).nullable(),
		deleted: z.boolean(),
		createdAt: epochMs(),
		updatedAt: epochMs(),
	})
	.refine((d) => (d.kind === "catalog" ? CATALOG_ID.test(d.ref) : HTTP_URL.test(d.ref)), {
		message: "ref does not match its kind",
		path: ["ref"],
	});

export const CONNECTORS_PUSH_MAX = 100;
export const CONNECTOR_KINDS = ["s3", "opds"] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];
export const CONNECTOR_LABEL_MAX = 40;
export const SHARED_BY_NAME_MAX = 60;
const SHARED_BY_USER_MAX = 64;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f-\u009f]*$/;

// A host and port only: never a scheme, path, query or userinfo, which could carry a credential.
const CONNECTOR_DISPLAY_HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]{0,252}))(:\d{1,5})?$/i;

/**
 * A storage connection as other devices see it. The address, bucket and keys
 * stay on the device that set it up; this row only lets other devices list it.
 */
export const SyncConnectorSchema = z.object({
	connectorId: z.string().regex(CONNECTOR_ID_PATTERN),
	kind: z.enum(CONNECTOR_KINDS),
	label: z.string().trim().min(1).max(CONNECTOR_LABEL_MAX),
	displayHost: z.string().max(260).regex(CONNECTOR_DISPLAY_HOST),
	plainHttp: z.boolean(),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
	// Set once, when the connection came from another account; a push without them never clears them.
	sharedBy: z
		.string()
		.min(1)
		.max(SHARED_BY_USER_MAX)
		.regex(NO_CONTROL_CHARACTERS)
		.nullable()
		.optional(),
	sharedByConnectorId: z.string().regex(CONNECTOR_ID_PATTERN).nullable().optional(),
	sharedByName: z
		.string()
		.trim()
		.max(SHARED_BY_NAME_MAX)
		.regex(NO_CONTROL_CHARACTERS)
		.nullable()
		.optional(),
});

export function isConnectorDisplayHost(host: string): boolean {
	return host.length <= 260 && CONNECTOR_DISPLAY_HOST.test(host);
}

export const SPEED_TESTS_PUSH_MAX = 1000;
export const SPEED_TEST_WPM_MAX = 5000;

/** `rsvpWpm` is null when the test ended after its read round. */
export const SyncSpeedTestSchema = z.object({
	testId: z.string().min(1).max(64),
	readingWpm: z.number().int().min(1).max(SPEED_TEST_WPM_MAX),
	rsvpWpm: z.number().int().min(1).max(SPEED_TEST_WPM_MAX).nullable(),
	passageId: z.string().min(1).max(64),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const CUSTOM_THEMES_PUSH_MAX = 200;

/** Untrusted like a theme file: the same name and colour rules, no contrast floor. */
export const SyncCustomThemeSchema = z.object({
	themeId: z.string().regex(CUSTOM_THEME_ID_REGEX),
	name: customThemeNameSchema,
	mode: themeSideSchema,
	colors: customThemeColorsSchema,
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const SAVED_MIXES_PUSH_MAX = 200;

/** A named ambience mix. `mix` may name sounds the server has never heard of. */
export const SyncSavedMixSchema = z.object({
	mixId: z.string().uuid(),
	name: savedMixNameSchema,
	mix: z.custom<string>(isAmbienceMixJson),
	deleted: z.boolean(),
	createdAt: epochMs(),
	updatedAt: epochMs(),
});

export const SyncPayloadSchema = z.object({
	// Cap is generous because serial chapter rows (seriesId set) carry no body
	// content/cover/TOC, so a 50k-row payload is still small in bytes. The real
	// ceiling on push size is the proxy body limit, not the row count.
	books: z.array(SyncBookSchema).max(50_000),
	settings: SyncSettingsSchema.nullable(),
	// No default: a client with highlight or glossary sync off omits the field,
	// and an omission deletes nothing. A list sent speaks only for the books the
	// push lists, plus glossary entries of no book.
	highlights: z.array(SyncHighlightSchema).max(5000).optional(),
	glossaryEntries: z.array(SyncGlossaryEntrySchema).max(5000).optional(),
	series: z.array(SyncSeriesSchema).max(500).optional().default([]),
	// Pushed incrementally against a watermark; deletions travel through their own
	// endpoints, never as omissions. Clients with more local rows clip before pushing.
	readingSessions: z.array(SyncReadingSessionSchema).max(50_000).optional().default([]),
	// No default: a client that pre-dates goals omits the field, and that must
	// not read as "this account has no goals".
	readingGoals: z.array(SyncReadingGoalSchema).max(5000).optional(),
	// No default, as with goals: an omitted array never means "no collections".
	collections: z.array(SyncCollectionSchema).max(COLLECTIONS_PUSH_MAX).optional(),
	collectionBooks: z.array(SyncCollectionBookSchema).max(COLLECTION_BOOKS_PUSH_MAX).optional(),
	// Only to a server with COLLECTION_ENTRIES_CAPABILITY; an older one would drop it unseen.
	collectionEntries: z.array(SyncCollectionEntrySchema).max(COLLECTION_ENTRIES_PUSH_MAX).optional(),
	smartShelves: z.array(SyncSmartShelfSchema).max(SMART_SHELVES_PUSH_MAX).optional(),
	// No default, as with goals: an omitted array never means "no bookmarks".
	bookmarks: z.array(SyncBookmarkSchema).max(BOOKMARKS_PUSH_MAX).optional(),
	// No default, as with goals: an omitted array never means "an empty wishlist".
	wishlist: z.array(SyncWishlistItemSchema).max(WISHLIST_PUSH_MAX).optional(),
	// No default, as with goals: an omitted array never means "no speed tests".
	speedTests: z.array(SyncSpeedTestSchema).max(SPEED_TESTS_PUSH_MAX).optional(),
	// No default, as with goals: an omitted array never means "no custom themes".
	customThemes: z.array(SyncCustomThemeSchema).max(CUSTOM_THEMES_PUSH_MAX).optional(),
	// No default, as with goals: an omitted array never means "no saved mixes".
	savedMixes: z.array(SyncSavedMixSchema).max(SAVED_MIXES_PUSH_MAX).optional(),
	// Only to a server with CONNECTORS_CAPABILITY; an older one would drop it unseen.
	connectors: z.array(SyncConnectorSchema).max(CONNECTORS_PUSH_MAX).optional(),
});

/**
 * The body of POST /api/sync/pull: the `X-Sync-Have` ids and the
 * `SYNC_HAVE_REVS_HEADER` value of a pull whose lists outgrow a header.
 */
export const SyncPullBodySchema = z.object({
	have: z.array(z.string().max(64)).max(50_000),
	haveRevs: z.string().max(4_000_000).optional(),
	/** The `SYNC_HAVE_PICTURES_HEADER` value. */
	havePictures: z.string().max(4_000_000).optional(),
});
export type SyncPullBody = z.infer<typeof SyncPullBodySchema>;

/** The server's reading of a push. Clients build pushes against `SyncPayloadSchema`. */
export const SyncPushSchema = SyncPayloadSchema.extend({
	settings: SyncSettingsPushSchema.nullable(),
});

/**
 * Why a pushed revision was not stored. `not-owner`: only the origin's owner
 * revises a book. `revision-taken`: the origin already holds that revision
 * (another device introduced it first). `invalid-map`: the map does not lead
 * from the stored revision. `shared-text`: a shared book's revision keeps too
 * little of the text its copies hold. `check-later`: too many shared texts to
 * check in one push; the next push tries again.
 */
export const REVISION_REFUSALS = [
	"not-owner",
	"revision-taken",
	"invalid-map",
	"shared-text",
	"check-later",
] as const;
export type RevisionRefusal = (typeof REVISION_REFUSALS)[number];

export function isRevisionRefusal(reason: string): reason is RevisionRefusal {
	return (REVISION_REFUSALS as readonly string[]).includes(reason);
}

/**
 * The stamps a push carried from a clock running ahead of the server's, after
 * the server clamped them to its own time. The pushing device adopts them, or
 * its future stamps would hide every newer row another device writes until real
 * time catches up. Lists only the clamped rows; a push with none gets no body.
 */
export const SyncPushStampsSchema = z.object({
	books: z
		.array(
			z.object({
				bookId: z.string(),
				updatedAt: epochMs(),
				metadataUpdatedAt: epochMs(),
				// Absent from a server that pre-dates the series revision.
				seriesUpdatedAt: epochMs().optional(),
			}),
		)
		.max(50_000),
	settingsUpdatedAt: epochMs().nullable(),
	/**
	 * Books whose anchors (position, highlights, bookmarks, sessions, goals)
	 * this push left out: the server could not place their stated revision,
	 * because the entry's hash did not match it, it lies past the account's
	 * own revision, or no map leads from it to the stored one. The rest of the
	 * book's entry is stored; the stored anchors stay as they were.
	 */
	unplacedAnchorBookIds: z.array(z.string()).max(50_000).optional(),
	/**
	 * Books whose pushed position the server did not take because it holds a
	 * newer one. The device pulls to get it; it never applies it from here.
	 */
	stalePositionBookIds: z.array(z.string()).max(50_000).optional(),
	/** Books whose pushed position lay past their text; the stored one stays. */
	rejectedPositionBookIds: z.array(z.string()).max(50_000).optional(),
	/** Revisions this push introduced through its `revisionMap`: the client takes each in as made. */
	admittedRevisions: z
		.array(z.object({ bookId: z.string(), contentRev: z.number().int() }))
		.max(50_000)
		.optional(),
	/**
	 * Revisions this push tried to introduce (content with a `revisionMap`) and
	 * the server did not store, with why. The rest of the entry is stored as if
	 * it carried no content. Absent from a server that pre-dates the field.
	 * A reason this client does not know is still a refusal: a closed enum
	 * would drop every stamp of the push.
	 */
	refusedRevisions: z
		.array(z.object({ bookId: z.string(), reason: z.string() }))
		.max(50_000)
		.optional(),
	/**
	 * Collections whose pushed picture did not fit the content quota: the rest
	 * of the row is stored, the stored picture stays. Absent from a server that
	 * pre-dates the field.
	 */
	refusedCollectionCoverIds: z.array(z.string()).max(50_000).optional(),
	/** Glossary entries whose pushed picture did not fit the content quota; the stored picture stays. */
	refusedGlossaryImageIds: z.array(z.string()).max(50_000).optional(),
	/**
	 * Books sent with a place revision whose stored place is the pushed one
	 * after this push. Only these let the device free a moved book's old
	 * copies: a place another device moved later stays, and is not listed.
	 * Absent from a server that pre-dates the field, which frees nothing.
	 */
	placedBookIds: z.array(z.string()).max(50_000).optional(),
});

// ---------------------------------------------------------------------------
// Inferred TypeScript types
// ---------------------------------------------------------------------------

export type SyncBook = z.infer<typeof SyncBookSchema>;
export type SyncSeries = z.infer<typeof SyncSeriesSchema>;
export type SyncSettings = z.infer<typeof SyncSettingsSchema>;
export type SyncHighlight = z.infer<typeof SyncHighlightSchema>;
export type SyncGlossaryEntry = z.infer<typeof SyncGlossaryEntrySchema>;
export type SyncReadingSession = z.infer<typeof SyncReadingSessionSchema>;
/** Ids per `/api/sync/delete-sessions` call; a client chunks a larger delete. */
export const DELETE_SESSIONS_BATCH_MAX = 500;

/** The push schema's id cap: an unknown id leaves a permanent placeholder tombstone. */
export const DeleteSessionsRequestSchema = z.object({
	sessionIds: z.array(z.string().min(1).max(64)).min(1).max(DELETE_SESSIONS_BATCH_MAX),
});

/** A malformed tombstone list deletes nothing rather than failing the pull. */
export const DeletedSessionIdsSchema = z.array(z.string()).catch([]);
export type SyncReadingGoal = z.infer<typeof SyncReadingGoalSchema>;
export type SyncCollection = z.infer<typeof SyncCollectionSchema>;
export type SyncCollectionBook = z.infer<typeof SyncCollectionBookSchema>;
export type SyncCollectionEntry = z.infer<typeof SyncCollectionEntrySchema>;
export type SyncSmartShelf = z.infer<typeof SyncSmartShelfSchema>;
export type SyncBookmark = z.infer<typeof SyncBookmarkSchema>;
export type SyncWishlistItem = z.infer<typeof SyncWishlistItemSchema>;
export type SyncCustomTheme = z.infer<typeof SyncCustomThemeSchema>;
export type SyncSavedMix = z.infer<typeof SyncSavedMixSchema>;
export type SyncSpeedTest = z.infer<typeof SyncSpeedTestSchema>;
export type SyncConnector = z.infer<typeof SyncConnectorSchema>;
export type SyncPayload = z.infer<typeof SyncPayloadSchema>;
export type SyncPush = z.infer<typeof SyncPushSchema>;
export type SyncPushStamps = z.infer<typeof SyncPushStampsSchema>;

/**
 * A pulled book. `originKey` is an opaque, server-computed identity of the
 * content's origin (same key = same source book, whoever holds a copy); a
 * client stores it and never sends it back.
 */
export type SyncResponseBook = SyncBook & {
	originKey?: string;
	/** The book is another account's, shared to this one: only the origin's owner revises it. */
	isCopy?: boolean;
	/**
	 * On a storage copy, with the owner's `sourceConnectorId` and `sourcePath`:
	 * the owner's name for that connection, null when the connection is gone.
	 * Never its address.
	 */
	sourceConnectorLabel?: string | null;
	/**
	 * On a storage copy, with its place: the account whose storage it is. A
	 * place binds only to a connection that account gave this one.
	 */
	sourceOwnerId?: string;
	/**
	 * On a storage copy whose place this account may no longer learn (it left
	 * the read): the book has a place, sent without it.
	 */
	sourcePlaceWithheld?: boolean;
	/**
	 * With the content of a later revision than the one the client stated it
	 * holds (`SYNC_HAVE_REVS_HEADER`): the maps that lead there, one per step,
	 * oldest first.
	 */
	revisionMaps?: BookRevisionMap[];
	/**
	 * The latest revision at which the text changed. A client holding that
	 * revision or a later one has the current text and keeps its own revision.
	 */
	textRev?: number;
};

/**
 * Set by the server when a book revision moved an end of the anchor off a word
 * that is gone. Pull only: a push cannot set it, and a pushed range clears it.
 */
type AnchorSnapped = { anchorSnapped?: boolean };
export type SyncPulledHighlight = SyncHighlight & AnchorSnapped;
export type SyncPulledBookmark = SyncBookmark & AnchorSnapped;

/** Server response shape - same as SyncPayload but settings is always present or null */
export type SyncResponse = {
	books: SyncResponseBook[];
	settings: SyncSettings | null;
	highlights: SyncPulledHighlight[];
	glossaryEntries: SyncGlossaryEntry[];
	series: SyncSeries[];
	/** Live sessions only; deleted ones are listed in `deletedSessionIds`. */
	readingSessions: SyncReadingSession[];
	/**
	 * Sessions deleted on any device since the pull's `sessionTombstonesSince`
	 * param, which every device drops locally. Ids rather than tombstoned rows so a
	 * client that pre-dates them cannot read one as live. Absent when the param is
	 * (older clients) or the server pre-dates tombstones.
	 */
	deletedSessionIds?: string[];
	/** Server time the tombstone list is complete up to: the next pull's param. */
	deletedSessionIdsAsOf?: number;
	/** Optional so a client pointed at an older server can do without it. */
	readingGoals?: SyncReadingGoal[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	collections?: SyncCollection[];
	collectionBooks?: SyncCollectionBook[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	collectionEntries?: SyncCollectionEntry[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	smartShelves?: SyncSmartShelf[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	bookmarks?: SyncPulledBookmark[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	wishlist?: SyncWishlistItem[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	speedTests?: SyncSpeedTest[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	customThemes?: SyncCustomTheme[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	savedMixes?: SyncSavedMix[];
	/** Optional so a client pointed at an older server can do without it. Tombstones included. */
	connectors?: SyncConnector[];
	/**
	 * Book ids whose body content the client must not upload: those the server
	 * holds content for, and shared copies, whose text only the owner's book
	 * sets. Lets the client skip re-uploading, which it cannot otherwise know:
	 * content is omitted from the response for every book the pull names as held,
	 * so its absence there is ambiguous. Optional so a client pointed at an older
	 * server can fall back instead of treating every book as missing.
	 */
	contentBookIds?: string[];
	/**
	 * How many of the account's books this client was not sent because it
	 * cannot read them (see sync-capabilities.ts); an app update brings them.
	 * Optional: older servers do not send it.
	 */
	withheldBookCount?: number;
	/** Those books' ids, sorted, so a client tells a newly withheld book from one it was told about. */
	withheldBookIds?: string[];
	/** Optional so a client pointed at an older server can do without it. */
	contentQuota?: ContentQuota;
	/**
	 * The server's clock (ms) as it answered, from which a client keeps its clock
	 * offset. Optional: older servers do not send it.
	 */
	serverTime?: number;
	/** See SERVER_SYNC_CAPABILITIES. Absent from servers before 3.0. */
	serverCapabilities?: string[];
};

/**
 * Server-side storage an account's live synced books take up, against its cap.
 * Measured by the server from what it stores; the client-supplied `fileSize`
 * plays no part.
 *
 * `yieldingBytes`: the part of `usedBytes` that originals sent unasked hold.
 * They give way to anything else, so a write the user wants has that much more room.
 */
export type ContentQuota = { usedBytes: number; quotaBytes: number; yieldingBytes?: number };

export const CONTENT_QUOTA_EXCEEDED = "content_quota_exceeded";

/**
 * Body of the 413 a push gets when some of its book content would not fit the
 * quota. Everything else in that push (positions, settings, highlights, the
 * books themselves) IS committed; only the content of `rejectedContentBookIds`
 * was left out, so those books stay on the device that holds their text.
 */
export type ContentQuotaExceeded = ContentQuota & {
	error: string;
	code: typeof CONTENT_QUOTA_EXCEEDED;
	rejectedContentBookIds: string[];
	/**
	 * Bytes each refused book would have added, so a client offers it again only
	 * once that much is free. Optional: older servers send only the ids.
	 */
	rejectedContentBytes?: Record<string, number>;
	/** As a 2xx push answer carries them: absent when nothing was clamped, or from a server that pre-dates stamps. */
	stamps?: SyncPushStamps;
};

/**
 * The body of `POST /api/account/delete`; the literal guards against an accidental call.
 * `password` is required for an account that has one; an account that signs in only
 * with Google or Discord sends none and needs a recent sign-in instead.
 */
export const DeleteAccountRequestSchema = z.object({
	confirm: z.literal("delete-account"),
	password: z.string().max(1024).optional(),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

/** Why the server refused an account deletion (403 `reason`); nothing was deleted. */
export type DeleteAccountRefusal =
	| "password_required"
	| "wrong_password"
	| "reauth_required"
	| "rate_limited";

export const DELETE_ACCOUNT_REFUSAL_MESSAGES: Record<DeleteAccountRefusal, string> = {
	password_required: "Enter your password to delete your account.",
	wrong_password: "That password is not correct.",
	reauth_required:
		"For your security, sign out and sign in again, then delete your account within 10 minutes.",
	rate_limited: "Too many attempts. Wait a minute, then try again.",
};

export function isDeleteAccountRefusal(value: unknown): value is DeleteAccountRefusal {
	return typeof value === "string" && Object.keys(DELETE_ACCOUNT_REFUSAL_MESSAGES).includes(value);
}
