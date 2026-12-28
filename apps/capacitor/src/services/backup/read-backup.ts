import {
	type ImportImage,
	MAX_DECODE_PIXELS,
	MAX_IMAGE_BYTES,
	MAX_IMAGE_BYTES_PER_BOOK,
	MAX_IMAGES_PER_BOOK,
	sniffImageDimensions,
} from "@lesefluss/book-import";
import {
	type BookMarkup,
	checkBookMarkup,
	SyncBookFieldsSchema,
	SyncBookmarkSchema,
	SyncCollectionBookSchema,
	SyncCollectionEntrySchema,
	SyncCollectionSchema,
	SyncConnectorSchema,
	SyncCustomThemeSchema,
	SyncGlossaryEntrySchema,
	SyncHighlightSchema,
	type SyncPageMark,
	SyncPageMarkSchema,
	SyncReadingGoalSchema,
	SyncReadingSessionSchema,
	type SyncResponse,
	SyncSavedMixSchema,
	SyncSeriesSchema,
	SyncSettingsSchema,
	SyncSmartShelfSchema,
	SyncSpeedTestSchema,
	SyncWishlistItemSchema,
} from "@lesefluss/core";
import { z } from "zod";
import { MAX_IMPORT_BYTES } from "../book-import/sources/read-file";
import type { ClaimedOriginal } from "../originals";
import { sha256OfBytes } from "../originals/paths";
import { FILE_CHUNK_BYTES, originalCap, ownBuffer } from "./limits";
import {
	readZipEntries,
	readZipEntry,
	streamZipEntry,
	type ZipEntry,
	ZipReadError,
	ZipUnsupportedError,
} from "./unzip";
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupManifest, IMAGE_EXT } from "./write-backup";

export class BackupReadError extends Error {}

class BackupDamagedError extends BackupReadError {}

const ManifestSchema = z.looseObject({
	format: z.literal(BACKUP_FORMAT),
	version: z.number().int().min(1),
	exportedAt: z.number().int().nonnegative().max(8.64e15),
});

/** Per book, what the backup holds beyond its sync row. */
export type BackupBookExtras = {
	lastRead: number | null;
	fileFormat: string;
	positionUnit: "word" | "page";
	/** Format 2 only: how many pictures `content.json` lists. */
	imageCount: number | null;
	/** Format 2 only: the original's file under `originals/`. */
	original: { sha256: string } | null;
};

export type OpenedBackup = {
	manifest: BackupManifest;
	data: SyncResponse;
	/** Live marks drawn on pages; none from a backup made before marks travelled. */
	pageMarks: SyncPageMark[];
	extras: Map<string, BackupBookExtras>;
	/** Rows that failed validation and were left out. */
	rejected: number;
	readBookContent: (bookId: string) => Promise<BackupBookContent | null>;
	/** The book's pictures within the import limits, those whose key is in `skip` left out. */
	readBookImages: (
		bookId: string,
		record: BackupBookContent,
		skip?: ReadonlySet<string>,
	) => Promise<BackupImages>;
	hasImages: (bookId: string) => boolean;
	hasOriginal: (bookId: string) => boolean;
	/** Format 1: the original file's bytes, or null when the backup holds none or one over the import size. */
	readOriginal: (bookId: string) => Promise<ArrayBuffer | null>;
	/**
	 * Format 2: the original file to read in pieces, or null when the backup holds
	 * none or one over its format's import size. Its pieces fail when damaged; the
	 * hash it claims is the backup's, for the writer to check.
	 */
	openOriginal: (bookId: string) => ClaimedOriginal | null;
};

/** `failed` counts the pictures the backup lists but that were damaged, missing or over a limit. */
export type BackupImages = { images: ImportImage[]; failed: number };

/** Manifest and data files are small; a large one is not one `writeBackup` made. */
const MAX_DATA_FILE_BYTES = 64 * 1024 * 1024;
/**
 * The most a backup may inflate to, all entries together: the book text deflates
 * a few times over, pictures and originals hardly at all, while a zip bomb gets a
 * thousand times its size out of each entry.
 */
const MIN_INFLATE_BUDGET = 512 * 1024 * 1024;
const INFLATE_RATIO = 32;

// Only raster and vector types the importer itself stores: the mime ends up in a data URL.
const IMAGE_MIMES = [
	"image/jpeg",
	"image/png",
	"image/gif",
	"image/webp",
	"image/svg+xml",
	"image/avif",
	"image/bmp",
] as const;

const SHA256 = /^[0-9a-f]{64}$/;

/** Format 1 names a picture's file in the book's folder, format 2 its blob by hash. */
const BackupImageSchema = z.object({
	key: z.string().min(1).max(2048),
	file: z.string().min(1).max(256).optional(),
	sha256: z.string().regex(SHA256).optional(),
	mime: z.enum(IMAGE_MIMES),
	width: z.number().int().nonnegative(),
	height: z.number().int().nonnegative(),
	isLineArt: z.boolean(),
});

const wordNumber = () => z.number().int().nonnegative();
const ChapterSchema = z.object({
	title: z.string().max(1000),
	startWord: wordNumber(),
	level: z.number().int().min(1).max(10).optional(),
});
// Like the importer, only web links: the reader opens a link's href as it is.
const LinkRangeSchema = z.object({
	href: z
		.string()
		.max(2000)
		.regex(/^https?:\/\//i),
	startWord: wordNumber(),
	endWord: wordNumber(),
});
const ImageAnchorSchema = z.object({
	word: wordNumber(),
	key: z.string().min(1).max(2048),
	alt: z.string().max(2000),
});

/** A JSON list column with its malformed items left out; null when the column is not a list. */
function jsonList(schema: z.ZodType) {
	return z
		.string()
		.nullable()
		.catch(null)
		.transform((raw) => {
			if (raw === null) return null;
			let items: unknown;
			try {
				items = JSON.parse(raw);
			} catch {
				return null;
			}
			if (!Array.isArray(items)) return null;
			const valid = items.filter((item) => schema.safeParse(item).success);
			return JSON.stringify(valid);
		});
}

const BackupBookContentSchema = z.object({
	content: z.string(),
	coverImage: z
		.string()
		.nullable()
		.catch(null)
		.transform((cover) => (cover?.startsWith("data:image/") ? cover : null)),
	chapters: jsonList(ChapterSchema),
	linkRanges: jsonList(LinkRangeSchema),
	imageAnchors: jsonList(ImageAnchorSchema),
	images: z.array(z.unknown()).catch([]),
});

export type BackupBookContent = Omit<z.infer<typeof BackupBookContentSchema>, "images"> & {
	images: z.infer<typeof BackupImageSchema>[];
	/** Format 2: the book's markup, checked against its text like any markup from outside. */
	markup: BookMarkup | null;
};

const BookExtrasSchema = z.object({
	bookId: z.string(),
	lastRead: z.number().int().nonnegative().nullable().catch(null),
	fileFormat: z
		.string()
		.regex(/^[a-z0-9]{1,8}$/)
		.catch("txt"),
	positionUnit: z.enum(["word", "page"]).catch("word"),
	imageCount: z.number().int().nonnegative().nullable().catch(null),
	original: z
		.object({ sha256: z.string().regex(SHA256) })
		.nullable()
		.catch(null),
});

/** `writeBackup` splits settings; only the synced half is ever applied. */
const BackupSettingsSchema = z.object({
	synced: SyncSettingsSchema.extend({
		// An unreadable mix must not cost the restore every other setting.
		ambienceMix: SyncSettingsSchema.shape.ambienceMix.catch(undefined),
	}),
});

const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		binary += String.fromCharCode(...bytes.subarray(i, i + step));
	}
	return btoa(binary);
}

// Text fields cut to what sync carries: a row over a cap would fail every push.
const CLAMPED_TEXT = [
	"title",
	"author",
	"description",
	"review",
	"note",
	"text",
	"label",
	"notes",
	"name",
	"seriesName",
	"seriesVolume",
] as const;

type SchemaDef = {
	type: string;
	innerType?: z.ZodType;
	shape?: Record<string, z.ZodType>;
	checks?: { _zod: { def: { check: string; maximum?: number } } }[];
};
const defOf = (schema: z.ZodType) => schema._zod.def as SchemaDef;

/** The `.max()` of a string or list field, through optional, nullable and default. */
function maxOf(field: z.ZodType | undefined, type: "string" | "array"): number | null {
	let inner = field;
	while (inner && ["optional", "nullable", "default"].includes(defOf(inner).type)) {
		inner = defOf(inner).innerType;
	}
	if (!inner || defOf(inner).type !== type) return null;
	// Since zod 4.6 `_zod.bag` no longer carries the cap; the check does.
	const max = defOf(inner).checks?.find((c) => c._zod.def.check === "max_length");
	return max?._zod.def.maximum ?? null;
}

function clampText(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, max);
	// Never leave half a surrogate pair at the end.
	return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** The row with its free text and per-segment speeds cut to the schema's caps. */
function clampRow(schema: z.ZodType, row: unknown): unknown {
	const shape = defOf(schema).shape;
	if (!shape || !row || typeof row !== "object" || Array.isArray(row)) return row;
	const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
	for (const key of CLAMPED_TEXT) {
		const value = out[key];
		const max = maxOf(shape[key], "string");
		if (typeof value === "string" && max !== null) out[key] = clampText(value, max);
	}
	const segments = out.segmentWpm;
	const maxSegments = maxOf(shape.segmentWpm, "array");
	if (Array.isArray(segments) && maxSegments !== null) {
		out.segmentWpm = segments.slice(0, maxSegments);
	}
	return out;
}

/** Valid live rows; invalid ones are counted, tombstones dropped (a restore never deletes). */
function validRows<T>(schema: z.ZodType<T>, rows: unknown, onReject: () => void): T[] {
	if (!Array.isArray(rows)) return [];
	const out: T[] = [];
	for (const row of rows) {
		const parsed = schema.safeParse(clampRow(schema, row));
		if (!parsed.success) onReject();
		else if (!(parsed.data as { deleted?: boolean }).deleted) out.push(parsed.data);
	}
	return out;
}

/**
 * Opens a backup written by `writeBackup`: checks the manifest, then reads and
 * validates every `data/` file. Book content is read later, one book at a time.
 * Files it does not know are ignored, so a newer minor addition still restores.
 */
export async function openBackup(blob: Blob): Promise<OpenedBackup> {
	let entries: Map<string, ZipEntry>;
	try {
		entries = await readZipEntries(blob);
	} catch (err) {
		if (err instanceof ZipReadError)
			throw new BackupReadError("This file is not a Lesefluss backup.");
		throw err;
	}

	let budget = Math.max(MIN_INFLATE_BUDGET, blob.size * INFLATE_RATIO);
	// A blob many books share is read once per book but counted once, or a small
	// backup of a large library would run out of budget it never spends.
	const charged = new Set<ZipEntry>();
	const charge = (entry: ZipEntry) => {
		if (charged.has(entry)) return;
		// A stored entry is read at its compressed size, which it may overstate.
		const cost = Math.max(entry.size, entry.compressedSize);
		if (cost > budget) {
			throw new BackupReadError("This backup unpacks to more than it could hold.");
		}
		budget -= cost;
		charged.add(entry);
	};
	const readEntry = async (entry: ZipEntry): Promise<Uint8Array> => {
		charge(entry);
		return readZipEntry(blob, entry);
	};

	const readJson = async (name: string, maxBytes?: number): Promise<unknown> => {
		const entry = entries.get(name);
		if (!entry) return undefined;
		if (maxBytes !== undefined && entry.size > maxBytes) {
			throw new BackupDamagedError(`The backup is damaged (${name}).`);
		}
		try {
			return JSON.parse(decoder.decode(await readEntry(entry)));
		} catch (err) {
			if (err instanceof ZipUnsupportedError) throw new BackupReadError(err.message);
			if (err instanceof ZipReadError || err instanceof SyntaxError) {
				throw new BackupDamagedError(`The backup is damaged (${name}).`);
			}
			throw err;
		}
	};

	const readData = (name: string) => readJson(name, MAX_DATA_FILE_BYTES);

	const parsedManifest = ManifestSchema.safeParse(await readData("manifest.json"));
	if (!parsedManifest.success) {
		throw new BackupReadError("This file is not a Lesefluss backup.");
	}
	const manifest = parsedManifest.data;
	if (manifest.version > BACKUP_VERSION) {
		throw new BackupReadError(
			"This backup was made by a newer version of Lesefluss. Update the app to restore it.",
		);
	}
	const addressed = manifest.version >= 2;

	let rejected = 0;
	const reject = () => {
		rejected++;
	};
	const rawBooks = await readData("data/books.json");
	const extras = new Map<string, BackupBookExtras>();
	for (const raw of Array.isArray(rawBooks) ? rawBooks : []) {
		const parsed = BookExtrasSchema.safeParse(raw);
		if (!parsed.success) continue;
		const { bookId, ...extra } = parsed.data;
		extras.set(bookId, extra);
	}
	const books = validRows(SyncBookFieldsSchema, rawBooks, reject);
	const settings = BackupSettingsSchema.safeParse(await readData("data/settings.json"));
	const rows = async <T>(schema: z.ZodType<T>, name: string) =>
		validRows(schema, await readData(`data/${name}.json`), reject);

	const data: SyncResponse = {
		books,
		settings: settings.success ? settings.data.synced : null,
		series: await rows(SyncSeriesSchema, "series"),
		highlights: await rows(SyncHighlightSchema, "highlights"),
		glossaryEntries: await rows(SyncGlossaryEntrySchema, "glossary"),
		readingSessions: await rows(SyncReadingSessionSchema, "readingSessions"),
		readingGoals: await rows(SyncReadingGoalSchema, "readingGoals"),
		bookmarks: await rows(SyncBookmarkSchema, "bookmarks"),
		collections: await rows(SyncCollectionSchema, "collections"),
		collectionBooks: await rows(SyncCollectionBookSchema, "collectionBooks"),
		collectionEntries: await rows(SyncCollectionEntrySchema, "collectionEntries"),
		smartShelves: await rows(SyncSmartShelfSchema, "smartShelves"),
		wishlist: await rows(SyncWishlistItemSchema, "wishlist"),
		speedTests: await rows(SyncSpeedTestSchema, "speedTests"),
		connectors: await rows(SyncConnectorSchema, "connectors"),
		customThemes: await rows(SyncCustomThemeSchema, "customThemes"),
		savedMixes: await rows(SyncSavedMixSchema, "savedMixes"),
	};

	// Marks are the one optional file: a damaged one costs the marks, not the restore.
	const rawPageMarks = await readData("data/pageMarks.json").catch((err) => {
		if (!(err instanceof BackupDamagedError)) throw err;
		reject();
		return undefined;
	});
	const pageMarks = validRows(SyncPageMarkSchema, rawPageMarks, reject);

	// A damaged book costs that book, not the rest of the restore.
	const readBookJson = (name: string, maxBytes?: number) =>
		readJson(name, maxBytes).catch((err) => {
			if (err instanceof BackupDamagedError) return null;
			throw err;
		});

	const readBookContent = async (bookId: string): Promise<BackupBookContent | null> => {
		const parsed = BackupBookContentSchema.safeParse(
			await readBookJson(`books/${bookId}/content.json`),
		);
		if (!parsed.success) return null;
		const images = parsed.data.images.flatMap((image) => {
			const valid = BackupImageSchema.safeParse(image);
			const usable = valid.success && (addressed ? valid.data.sha256 : valid.data.file);
			return usable ? [valid.data] : [];
		});
		let markup: BookMarkup | null = null;
		const markupName = `books/${bookId}/markup.json`;
		if (addressed && entries.has(markupName)) {
			const raw = await readBookJson(markupName, MAX_DATA_FILE_BYTES);
			const checked = raw === null ? null : checkBookMarkup(raw, parsed.data.content);
			// Unreadable markup costs the styling, not the book: it reads as plain text.
			markup = checked?.ok ? checked.markup : null;
		}
		return { ...parsed.data, images, markup };
	};

	const imageEntry = (bookId: string, image: BackupBookContent["images"][number]) =>
		addressed
			? entries.get(`blobs/${image.sha256}.${IMAGE_EXT[image.mime] ?? "bin"}`)
			: entries.get(`books/${bookId}/${image.file}`);

	const readBookImages = async (
		bookId: string,
		record: BackupBookContent,
		skip?: ReadonlySet<string>,
	): Promise<BackupImages> => {
		const images: ImportImage[] = [];
		let failed = 0;
		let bytesTaken = 0;
		for (const image of record.images) {
			if (skip?.has(image.key)) continue;
			const entry = imageEntry(bookId, image);
			if (
				!entry ||
				entry.size > MAX_IMAGE_BYTES ||
				images.length + (skip?.size ?? 0) >= MAX_IMAGES_PER_BOOK ||
				bytesTaken + entry.size > MAX_IMAGE_BYTES_PER_BOOK
			) {
				failed++;
				continue;
			}
			// A damaged image costs that picture, not the book.
			const bytes = await readEntry(entry).catch((err) => {
				if (err instanceof BackupReadError) throw err;
				return null;
			});
			if (!bytes || (addressed && (await sha256OfBytes(ownBuffer(bytes))) !== image.sha256)) {
				failed++;
				continue;
			}
			bytesTaken += bytes.length;
			// The header's size over the backup's claim; past the decode cap the
			// importer never analyses a picture, so it is never line art either.
			const size = sniffImageDimensions(bytes);
			const width = size?.width ?? image.width;
			const height = size?.height ?? image.height;
			images.push({
				key: image.key,
				mime: image.mime,
				dataUrl: `data:${image.mime};base64,${bytesToBase64(bytes)}`,
				width,
				height,
				isLineArt: image.isLineArt && width * height <= MAX_DECODE_PIXELS,
			});
		}
		return { images, failed };
	};

	const booksWithImages = new Set<string>();
	for (const name of entries.keys()) {
		const match = /^books\/([^/]+)\/images\//.exec(name);
		if (match?.[1]) booksWithImages.add(match[1]);
	}
	const originalEntry = (bookId: string) => {
		const extra = extras.get(bookId);
		if (!extra) return undefined;
		if (!addressed) return entries.get(`books/${bookId}/original.${extra.fileFormat}`);
		return extra.original
			? entries.get(`originals/${extra.original.sha256}.${extra.fileFormat}`)
			: undefined;
	};

	const readOriginal = async (bookId: string): Promise<ArrayBuffer | null> => {
		const entry = originalEntry(bookId);
		if (addressed || !entry || entry.size > MAX_IMPORT_BYTES) return null;
		const bytes = await readEntry(entry).catch((err) => {
			if (err instanceof BackupReadError) throw err;
			return null;
		});
		return bytes ? ownBuffer(bytes) : null;
	};

	const openOriginal = (bookId: string): ClaimedOriginal | null => {
		const extra = extras.get(bookId);
		const entry = originalEntry(bookId);
		if (!addressed || !extra?.original || !entry || entry.size > originalCap(extra.fileFormat)) {
			return null;
		}
		charge(entry);
		return {
			sha256: extra.original.sha256,
			size: entry.size,
			extension: extra.fileFormat,
			chunks: () => streamZipEntry(blob, entry, FILE_CHUNK_BYTES),
		};
	};

	return {
		manifest: manifest as BackupManifest,
		data,
		pageMarks,
		extras,
		rejected,
		readBookContent,
		readBookImages,
		hasImages: (bookId) =>
			addressed ? (extras.get(bookId)?.imageCount ?? 0) > 0 : booksWithImages.has(bookId),
		hasOriginal: (bookId) => originalEntry(bookId) !== undefined,
		readOriginal,
		openOriginal,
	};
}
