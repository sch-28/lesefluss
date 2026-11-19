import type { ImportImage } from "@lesefluss/book-import";
import {
	SyncBookmarkSchema,
	SyncBookSchema,
	SyncCollectionBookSchema,
	SyncCollectionSchema,
	SyncGlossaryEntrySchema,
	SyncHighlightSchema,
	SyncReadingGoalSchema,
	SyncReadingSessionSchema,
	type SyncResponse,
	SyncSeriesSchema,
	SyncSettingsSchema,
	SyncSmartShelfSchema,
	SyncSpeedTestSchema,
	SyncWishlistItemSchema,
} from "@lesefluss/core";
import { z } from "zod";
import {
	readZipEntries,
	readZipEntry,
	type ZipEntry,
	ZipReadError,
	ZipUnsupportedError,
} from "./unzip";
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupManifest } from "./write-backup";

export class BackupReadError extends Error {}

class BackupDamagedError extends BackupReadError {}

const ManifestSchema = z.looseObject({
	format: z.literal(BACKUP_FORMAT),
	version: z.number().int(),
	exportedAt: z.number().int().nonnegative().max(8.64e15),
});

/** Per book, what the backup holds beyond its sync row. */
export type BackupBookExtras = { lastRead: number | null; fileFormat: string };

export type OpenedBackup = {
	manifest: BackupManifest;
	data: SyncResponse;
	extras: Map<string, BackupBookExtras>;
	/** Rows that failed validation and were left out. */
	rejected: number;
	readBookContent: (bookId: string) => Promise<BackupBookContent | null>;
	readBookImages: (bookId: string, record: BackupBookContent) => Promise<ImportImage[]>;
};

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

const BackupImageSchema = z.object({
	key: z.string().min(1).max(2048),
	file: z.string().min(1).max(256),
	mime: z.enum(IMAGE_MIMES),
	width: z.number().int().nonnegative(),
	height: z.number().int().nonnegative(),
	isLineArt: z.boolean(),
});

const BackupBookContentSchema = z.object({
	content: z.string(),
	coverImage: z.string().nullable().catch(null),
	chapters: z.string().nullable().catch(null),
	wordIndex: z.string().nullable().catch(null),
	linkRanges: z.string().nullable().catch(null),
	imageAnchors: z.string().nullable().catch(null),
	images: z.array(z.unknown()).catch([]),
});

export type BackupBookContent = Omit<z.infer<typeof BackupBookContentSchema>, "images"> & {
	images: z.infer<typeof BackupImageSchema>[];
};

const BookExtrasSchema = z.object({
	bookId: z.string(),
	lastRead: z.number().int().nonnegative().nullable().catch(null),
	fileFormat: z
		.string()
		.regex(/^[a-z0-9]{1,8}$/)
		.catch("txt"),
});

/** `writeBackup` splits settings; only the synced half is ever applied. */
const BackupSettingsSchema = z.object({ synced: SyncSettingsSchema });

const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		binary += String.fromCharCode(...bytes.subarray(i, i + step));
	}
	return btoa(binary);
}

/** Valid live rows; invalid ones are counted, tombstones dropped (a restore never deletes). */
function validRows<T>(schema: z.ZodType<T>, rows: unknown, onReject: () => void): T[] {
	if (!Array.isArray(rows)) return [];
	const out: T[] = [];
	for (const row of rows) {
		const parsed = schema.safeParse(row);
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

	const readJson = async (name: string): Promise<unknown> => {
		const entry = entries.get(name);
		if (!entry) return undefined;
		try {
			return JSON.parse(decoder.decode(await readZipEntry(blob, entry)));
		} catch (err) {
			if (err instanceof ZipUnsupportedError) throw new BackupReadError(err.message);
			if (err instanceof ZipReadError || err instanceof SyntaxError) {
				throw new BackupDamagedError(`The backup is damaged (${name}).`);
			}
			throw err;
		}
	};

	const parsedManifest = ManifestSchema.safeParse(await readJson("manifest.json"));
	if (!parsedManifest.success) {
		throw new BackupReadError("This file is not a Lesefluss backup.");
	}
	const manifest = parsedManifest.data;
	if (manifest.version > BACKUP_VERSION) {
		throw new BackupReadError(
			"This backup was made by a newer version of Lesefluss. Update the app to restore it.",
		);
	}

	let rejected = 0;
	const reject = () => {
		rejected++;
	};
	const rawBooks = await readJson("data/books.json");
	const extras = new Map<string, BackupBookExtras>();
	for (const raw of Array.isArray(rawBooks) ? rawBooks : []) {
		const parsed = BookExtrasSchema.safeParse(raw);
		if (!parsed.success) continue;
		const { bookId, lastRead, fileFormat } = parsed.data;
		extras.set(bookId, { lastRead, fileFormat });
	}
	const books = validRows(SyncBookSchema, rawBooks, reject);
	const settings = BackupSettingsSchema.safeParse(await readJson("data/settings.json"));
	const rows = async <T>(schema: z.ZodType<T>, name: string) =>
		validRows(schema, await readJson(`data/${name}.json`), reject);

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
		smartShelves: await rows(SyncSmartShelfSchema, "smartShelves"),
		wishlist: await rows(SyncWishlistItemSchema, "wishlist"),
		speedTests: await rows(SyncSpeedTestSchema, "speedTests"),
	};

	// A damaged book costs that book, not the rest of the restore.
	const readBookContent = async (bookId: string): Promise<BackupBookContent | null> => {
		const raw = await readJson(`books/${bookId}/content.json`).catch((err) => {
			if (err instanceof BackupDamagedError) return null;
			throw err;
		});
		const parsed = BackupBookContentSchema.safeParse(raw);
		if (!parsed.success) return null;
		const images = parsed.data.images.flatMap((image) => {
			const valid = BackupImageSchema.safeParse(image);
			return valid.success ? [valid.data] : [];
		});
		return { ...parsed.data, images };
	};

	const readBookImages = async (
		bookId: string,
		record: BackupBookContent,
	): Promise<ImportImage[]> => {
		const images: ImportImage[] = [];
		for (const image of record.images) {
			const entry = entries.get(`books/${bookId}/${image.file}`);
			if (!entry) continue;
			// A damaged image costs that picture, not the book.
			const bytes = await readZipEntry(blob, entry).catch(() => null);
			if (!bytes) continue;
			images.push({
				key: image.key,
				mime: image.mime,
				dataUrl: `data:${image.mime};base64,${bytesToBase64(bytes)}`,
				width: image.width,
				height: image.height,
				isLineArt: image.isLineArt,
			});
		}
		return images;
	};

	return {
		manifest: manifest as BackupManifest,
		data,
		extras,
		rejected,
		readBookContent,
		readBookImages,
	};
}
