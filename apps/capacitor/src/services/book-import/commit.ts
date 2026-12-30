import {
	BOOK_FORMAT_IMPORTER_VERSION,
	type BookPayload,
	generateBookId,
	IMPORTER_VERSION,
	type ImportReport,
	importReportCounts,
	importTokenizerVersion,
	normalizeCoverDataUrl,
	serializeImportReport,
	utf8ByteLength,
} from "@lesefluss/book-import";
import {
	BOOK_SOURCE_PATH_MAX,
	DEFAULT_PAGE_OPTIONS,
	type PageOptions,
	POSITIONS_PER_PAGE,
	serializeBookMarkup,
} from "@lesefluss/core";
import { FIELD_LIMITS } from "../../pages/library/book-fields";
import { log } from "../../utils/log";
import {
	type BlobBackend,
	blobBackend,
	hashImages,
	type PendingBlob,
	releaseBlobs,
	storeBookBlobs,
} from "../blobs";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { Book, NewBook } from "../db/schema";
import {
	type ClaimedOriginal,
	type KeptOriginal,
	keepClaimedOriginal,
	keepOriginal,
	platformBackend,
	releaseOriginal,
	sha256OfBytes,
} from "../originals";
import type { OriginalsBackend } from "../originals/paths";
import { buildPageMapFor } from "../page-maps";
import { queryClient } from "../query-client";
import { setReaderView } from "../reader-view";
import { applyImportSeriesChoice, scheduleCollectionReconcile } from "../series-collections";
import { errorMessage, reportEvent } from "../telemetry";
import { storeBookImages } from "./store-images";
import type { ImportExtras, ImportOverrides, ImportSeriesChoice, StoredOriginal } from "./types";

const savingOriginal = new Set<string>();

export function isSavingOriginal(id: string): boolean {
	return savingOriginal.has(id);
}

/**
 * The `books` row an import produces. Pure, so the precedence between what the
 * parser guessed and what the reader corrected is testable without a database.
 *
 * `overrides` come from the Add book page and win outright: the reader saw the
 * parser's guess and changed it. An import that commits without being shown
 * (the catalog) passes none, and the parser's values stand.
 */
export function buildImportedBookRow(
	payload: BookPayload,
	extras: ImportExtras,
	overrides: ImportOverrides | undefined,
	stamps: {
		id: string;
		addedAt: number;
		size: number;
		stored?: StoredOriginal;
		/** The file's hash when it could not be kept, so "Add the file" can still prove it. */
		fingerprint?: string;
	},
): NewBook {
	const { id, addedAt, size, stored, fingerprint } = stamps;
	// A read-only hint: a wrong series is fixed by moving the book between collections.
	const series = { name: payload.seriesName ?? null, index: payload.seriesIndex ?? null };
	return {
		id,
		title: overrides?.title ?? payload.title,
		author: overrides ? overrides.author : (payload.author ?? null),
		description:
			(overrides ? overrides.description : (payload.description ?? null))?.slice(
				0,
				FIELD_LIMITS.description,
			) ?? null,
		// Same shape as `author` above: when the Add book page was shown, its value
		// wins outright, including a deliberate clearing to null. Only an import
		// that skipped the sheet falls back to the service, then the file itself.
		// Capped like sourceUrl below - one over-long field 400s the entire sync
		// snapshot, not just this book.
		language:
			(overrides ? overrides.language : (extras.language ?? payload.language ?? null))?.slice(
				0,
				FIELD_LIMITS.language,
			) ?? null,
		status: overrides?.status ?? null,
		rating: overrides?.rating ?? null,
		review: overrides?.review ?? null,
		tags: overrides?.tags ?? null,
		fileFormat: payload.fileFormat,
		filePath: stored?.filePath ?? null,
		...(stored && {
			originalSha256: stored.sha256,
			originalFormat: stored.format,
			sourceSha256: stored.sourceSha256 ?? stored.sha256,
		}),
		...(!stored && fingerprint && { sourceSha256: fingerprint }),
		...(payload.pageCount && {
			positionUnit: "page" as const,
			wordCount: payload.pageCount * POSITIONS_PER_PAGE,
		}),
		...(payload.pageCount && payload.pageDirection && { pageOptions: pageOptionsHint(payload) }),
		...importerVersions(payload),
		tokenizerVersion: importTokenizerVersion(payload),
		size,
		isActive: false,
		addedAt,
		updatedAt: addedAt,
		metadataUpdatedAt: addedAt,
		seriesName: series.name,
		seriesIndex: series.name ? series.index : null,
		seriesVolume: series.name ? (payload.seriesVolume ?? null) : null,
		seriesUpdatedAt: series.name ? addedAt : 0,
		lastRead: null,
		source: extras.source ?? null,
		catalogId: extras.catalogId ?? null,
		// Capped to what SyncBookSchema accepts: one over-long redirect target
		// would otherwise fail the whole push payload, not just this book.
		sourceUrl: extras.sourceUrl?.slice(0, 2000) ?? null,
		...connectorSource(extras),
	};
}

/** Both or neither, and only what sync takes: an over-long path would fail the whole push. */
function connectorSource(
	extras: ImportExtras,
): Pick<NewBook, "sourceConnectorId" | "sourcePath" | "sourceSize"> {
	const { sourceConnectorId, sourcePath, sourceSize = null } = extras;
	return sourceConnectorId && sourcePath && sourcePath.length <= BOOK_SOURCE_PATH_MAX
		? { sourceConnectorId, sourcePath, sourceSize }
		: { sourceConnectorId: null, sourcePath: null, sourceSize: null };
}

/**
 * The file's own reading direction, kept unstamped: it never syncs, and any
 * options the reader set, here or on another device, win over it.
 */
function pageOptionsHint(payload: BookPayload): string {
	const options: PageOptions = {
		...DEFAULT_PAGE_OPTIONS,
		direction: payload.pageDirection ?? DEFAULT_PAGE_OPTIONS.direction,
	};
	return JSON.stringify(options);
}

function importerVersionOf(payload: Pick<BookPayload, "markup">): number {
	return payload.markup ? BOOK_FORMAT_IMPORTER_VERSION : IMPORTER_VERSION;
}

/** A fresh import is already what the upgrade pipeline would make of its original. */
function importerVersions(payload: BookPayload) {
	const version = importerVersionOf(payload);
	return { importerVersion: version, upgradeImporterVersion: version };
}

/**
 * Persist a parsed `BookPayload` to the database and keep the original file
 * bytes. Single writer for all import paths.
 */
export async function commitBook(
	parsed: BookPayload,
	extras: ImportExtras,
	/** Reader's corrections from the Add book page, applied over what the parser
	 *  guessed. Absent when an import commits without being shown. */
	overrides?: ImportOverrides,
	options: {
		awaitBackgroundWork?: boolean;
		series?: ImportSeriesChoice;
		stored?: StoredOriginal;
		/** A page book's file could not be kept: the book stays, without its pages. Called with its title. */
		onPageFileNotKept?: (title: string) => void;
	} = {},
): Promise<Book> {
	const id = generateBookId();
	const addedAt = Date.now();
	const size = utf8ByteLength(parsed.content);

	const coverImage = await normalizeCoverDataUrl(parsed.coverImage ?? null);
	const blobs = await toBlobImages(parsed);
	const payload = blobs?.payload ?? parsed;
	const pageFile =
		!options.stored && payload.original && (payload.pageCount || blobs?.blobs.length)
			? await keepFileFirst(payload.original)
			: null;
	const startedAt = performance.now();
	try {
		await queries.addBookWithContent(
			buildImportedBookRow(payload, extras, overrides, {
				id,
				addedAt,
				size,
				stored: options.stored ?? pageFile?.stored,
				fingerprint: payload.pageCount ? pageFile?.fingerprint : undefined,
			}),
			payload.content,
			coverImage,
			payload.chapters ?? null,
			payload.linkRanges ?? null,
			payload.fileFormat === "epub" ||
				payload.fileFormat === "fb2" ||
				payload.fileFormat === "docx" ||
				payload.fileFormat === "mobi"
				? (payload.imageAnchors ?? [])
				: null,
			payload.markup ? serializeBookMarkup(payload.markup) : null,
			payload.importReport ? serializeImportReport(payload.importReport) : null,
		);
	} catch (err) {
		pageFile?.done();
		if (pageFile?.stored) await releaseOriginal(pageFile.stored.filePath, null).catch(() => {});
		throw err;
	}
	pageFile?.done();
	if (payload.pageCount && pageFile && !pageFile.stored) {
		const title = await liveTitle(id);
		if (title !== null) options.onPageFileNotKept?.(title);
	}
	if (payload.importReport) reportImportNotes(payload.importReport, payload.fileFormat);
	log(
		"book-import",
		`committed ${id}: ${size} bytes in ${Math.round(performance.now() - startedAt)} ms`,
	);

	// The book is readable now. An imageless text book's original file copy and the image rows
	// are megabytes over the native bridge, so they land after the Add book page
	// has closed rather than keeping the reader waiting on them. A caller with
	// no sheet (folder scan, catalog) waits instead, which also keeps one
	// payload's bytes alive at a time.
	const fromDeviceFile = isFromDeviceFile(extras);
	const backgroundWork = finishImportInBackground(
		id,
		payload,
		blobs,
		fromDeviceFile,
		!!pageFile?.stored,
	).then(() => linkImportedPages(id, payload.pageLeads));
	if (options.awaitBackgroundWork) await backgroundWork;
	if (fromDeviceFile)
		void backgroundWork
			.catch(() => {})
			// Lazily: the moves pull in the sync client and the connectors, which an import does not need otherwise.
			.then(() => import("../files/default-place"))
			.then((places) => places.placeNewImport(id))
			.catch((err) =>
				log.warn("book-import", "moving the new book to its default place failed:", err),
			);

	if (options.series) {
		const hint = {
			seriesName: payload.seriesName ?? null,
			seriesIndex: payload.seriesIndex ?? null,
		};
		try {
			await applyImportSeriesChoice(id, hint, options.series);
		} catch (err) {
			// The book is written: failing here would leave it staged, and a retry would add it twice.
			log.warn("book-import", "series choice failed:", err);
			reportEvent("collection_write_error", { message: errorMessage(err) });
		}
	}
	if (payload.seriesName) await scheduleCollectionReconcile();
	// A text book's fingerprint lands with its original, after the background work.
	void backgroundWork
		.catch(() => {})
		.then(async () => {
			if (!(await queries.hasLiveCollectionEntries())) return;
			await scheduleCollectionReconcile();
			// Lazy: the social client loads sync, which the import path must not.
			const { scheduleSharedCopyLinks } = await import("../social/collection-shares");
			scheduleSharedCopyLinks();
		})
		.catch((err) => log.warn("book-import", "collection entry link failed:", err));

	const stored = await queries.getBook(id);
	if (!stored) throw new Error(`commitBook: ${id} disappeared after insert`);
	return stored;
}

/** After the original is kept, so the map is keyed by its hash. A failure leaves the pages for their first view to link. */
async function linkImportedPages(id: string, leads: string[] | null | undefined): Promise<void> {
	if (!leads?.length) return;
	try {
		await buildPageMapFor(id, leads);
	} catch (err) {
		log.warn("book-import", `page map for ${id} failed:`, err);
	}
}

/** Counts only: tag names and text never leave the device. */
function reportImportNotes(report: ImportReport, fileFormat: string): void {
	const counts = importReportCounts(report);
	if (Object.values(counts).every((n) => n === 0)) return;
	reportEvent("import_report", { extra: { fileFormat, ...counts } });
}

type BlobImages = { payload: BookPayload; blobs: PendingBlob[]; store: BlobBackend };

/**
 * A book-format import keeps its images in the blob store, keyed by sha256:
 * the anchors are rewritten to the hashes before the content row is written.
 * Null keeps the `book_images` rows (legacy importer, or no blob store here).
 */
export async function toBlobImages(payload: BookPayload): Promise<BlobImages | null> {
	const store = blobBackend();
	if (!store || !payload.markup || !payload.images?.length) return null;
	const { blobs, shaOf } = await hashImages(payload.images);
	const keyOf = (key: string) => shaOf.get(key) ?? key;
	return {
		store,
		blobs,
		payload: {
			...payload,
			images: null,
			imageAnchors: payload.imageAnchors?.map((a) => ({ ...a, key: keyOf(a.key) })) ?? null,
			markup: {
				...payload.markup,
				imageAnchors: payload.markup.imageAnchors.map((a) => ({ ...a, image: keyOf(a.image) })),
			},
		},
	};
}

type PageFile = { stored?: StoredOriginal; fingerprint?: string; done: () => void };

/**
 * Kept before the row exists, so a reload or kill never leaves a page book
 * without its file, nor a book with pictures without the file they are repaired from; a kill before the insert leaves only an unnamed file for
 * the start-up sweep. `done` lifts the sweep's hold once the row names the file.
 */
async function keepFileFirst(original: NonNullable<BookPayload["original"]>): Promise<PageFile> {
	const backend = platformBackend();
	if (backend) {
		try {
			const kept = await keepOriginal(original.bytes, original.extension, backend);
			return {
				stored: { filePath: kept.filePath, sha256: kept.sha256, format: original.extension },
				done: kept.done,
			};
		} catch (err) {
			log.warn("book-import", "Failed to keep the file before the row:", err);
		}
	}
	return { fingerprint: await sha256OfBytes(original.bytes), done: () => {} };
}

/** A new text PDF opens as its original pages, unless the reader is set to start in RSVP, which only the text has. */
async function openNewPdfAsPages(id: string): Promise<void> {
	const { defaultReaderMode } = await queries.getSettings();
	if (defaultReaderMode !== "rsvp") setReaderView(id, "pages");
}

/** Picked, shared or scanned here; not from the catalog, the web or the user's own storage. */
function isFromDeviceFile(extras: ImportExtras): boolean {
	return !extras.source && !extras.catalogId && !extras.sourceUrl && !extras.sourceConnectorId;
}

/** Everything but the file when `isKept`: `keepFileFirst` kept it before the insert. */
async function finishImportInBackground(
	id: string,
	payload: BookPayload,
	blobImages: BlobImages | null,
	fromDeviceFile: boolean,
	isKept: boolean,
): Promise<void> {
	if (payload.original && !payload.pageCount) {
		const kept = isKept || (await saveOriginalFile(id, payload.original));
		if (kept && payload.fileFormat === "pdf") await openNewPdfAsPages(id);
		// Lazily: the upload pulls in the sync client, which an import does not need otherwise.
		// A file from this device waits for its default place (`placeNewImport`), which queues it when that is this device.
		if (kept && !fromDeviceFile)
			void import("../sync/original-upload")
				.then((uploads) => uploads.queueTextOriginalUpload(id))
				.catch((err) => log.warn("book-import", "could not queue the original's upload:", err));
	}
	if (blobImages) {
		const startedAt = performance.now();
		const recorded = await storeBookBlobs(id, blobImages.blobs, blobImages.store);
		log(
			"book-import",
			`stored ${recorded}/${blobImages.blobs.length} image blobs for ${id} in ${Math.round(performance.now() - startedAt)} ms`,
		);
		return;
	}
	const images = payload.images ?? [];
	if (images.length === 0) return;
	const startedAt = performance.now();
	const written = await storeBookImages(id, images, "book_images_write_error");
	log(
		"book-import",
		`stored ${written}/${images.length} images for ${id} (${Math.round(
			images.reduce((sum, img) => sum + img.dataUrl.length, 0) / 1024,
		)} KB base64) in ${Math.round(performance.now() - startedAt)} ms`,
	);
}

async function liveTitle(id: string): Promise<string | null> {
	const book = await queries.getBook(id);
	return book && !book.deleted ? book.title : null;
}

/**
 * Keep the original file and record it, with its hash, on the row. Returns
 * the stored path, or null when the book is gone, this build keeps no
 * originals (web without OPFS) or the write failed.
 */
export function saveOriginalFile(
	id: string,
	original: NonNullable<BookPayload["original"]>,
	fileFormat?: NewBook["fileFormat"],
): Promise<string | null> {
	return saveKept(
		id,
		(backend) => keepOriginal(original.bytes, original.extension, backend),
		original.extension,
		fileFormat,
	);
}

/** `saveOriginalFile` for a file read in pieces; null too when its bytes are not the hash it claims. */
export function saveClaimedOriginal(
	id: string,
	original: ClaimedOriginal,
	fileFormat?: NewBook["fileFormat"],
): Promise<string | null> {
	return saveKept(
		id,
		(backend) => keepClaimedOriginal(original, backend),
		original.extension,
		fileFormat,
	);
}

async function saveKept(
	id: string,
	keep: (backend: OriginalsBackend) => Promise<KeptOriginal & { done: () => void }>,
	extension: string,
	fileFormat: NewBook["fileFormat"] | undefined,
): Promise<string | null> {
	const backend = platformBackend();
	if (!backend) return null;
	savingOriginal.add(id);
	try {
		const kept = await keep(backend);
		try {
			const stored = { filePath: kept.filePath, sha256: kept.sha256, format: extension };
			// The copy runs after the commit returned, so the reader may have deleted the book meanwhile.
			if (await recordOriginal(id, stored, fileFormat)) return kept.filePath;
			kept.done();
			await releaseOriginal(kept.filePath, id, backend).catch(() => {});
			return null;
		} finally {
			kept.done();
		}
	} catch (err) {
		// The book row and content are committed and readable; the original is
		// only kept for re-parse, so the book stays without one, like a txt import.
		log.warn("book-import", "Failed to save original file; keeping book without it:", err);
		return null;
	} finally {
		savingOriginal.delete(id);
	}
}

/**
 * Name a kept original on the book's row. False when the book is gone: a file
 * recorded on a tombstone would never be unlinked, so the caller releases it.
 */
export async function recordOriginal(
	id: string,
	stored: StoredOriginal,
	fileFormat?: NewBook["fileFormat"],
): Promise<boolean> {
	const book = await queries.getBook(id);
	if (!book || book.deleted) return false;
	// The original lives on this device only, so recording it must not
	// make the row look freshly edited to sync.
	await queries.updateBook(
		id,
		{
			fileFormat,
			filePath: stored.filePath,
			originalSha256: stored.sha256,
			originalFormat: stored.format,
			// The file it was imported from: set once, so link-up still finds it after a later upgrade.
			...(!book.sourceSha256 && { sourceSha256: stored.sha256 }),
		},
		Date.now(),
		{ isDeviceLocal: true },
	);
	// Not the book's own query: a reader holding the row must not get a new book mid-read.
	void queryClient.invalidateQueries({ queryKey: bookKeys.filePath(id), exact: true });
	return true;
}

/**
 * Remove a book, and its stored original once no other book uses it.
 * `mergedInto` names the page book a merge carried this one into.
 */
export async function removeBook(
	book: Pick<Book, "id" | "filePath">,
	mergedInto: string | null = null,
): Promise<void> {
	// The caller's row may predate a file that landed later (deferred copy,
	// attach), and a file recorded on a tombstone would never be unlinked.
	const filePath = (await queries.getBook(book.id))?.filePath ?? book.filePath;
	const blobShas = (await queries.getBookBlobs(book.id)).map((b) => b.sha256);
	// Rows first. `deleteBook` can throw, and unlinking ahead of it would leave a
	// book that still exists with its only local copy gone, so it could neither
	// be opened nor re-parsed. A file left behind by a failed delete is wasted
	// space until the start-up sweep takes it.
	await queries.deleteBook(book.id, mergedInto);
	// Lazily: the moves pull in the sync client and the connectors.
	void import("../files/moves")
		.then(({ forgetMoveNotices }) => forgetMoveNotices(book.id))
		.catch((err) => log.warn("book-import", "forgetting the move notices failed:", err));

	if (filePath) {
		try {
			await releaseOriginal(filePath, book.id);
		} catch (err) {
			log.warn("book-import", "Failed to delete book file:", err);
		}
	}
	try {
		await releaseBlobs(blobShas);
	} catch (err) {
		log.warn("book-import", "Failed to delete book images:", err);
	}
}
