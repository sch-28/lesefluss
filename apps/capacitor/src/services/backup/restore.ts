import { Capacitor } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import type { ImportImage } from "@lesefluss/book-import";
import {
	type BookMarkup,
	FIRST_CONTENT_REV,
	parseBookMarkup,
	serializeBookMarkup,
} from "@lesefluss/core";
import { useSyncExternalStore } from "react";
import { log } from "../../utils/log";
import { blobBackend, hashImages, type PendingBlob, storeBookBlobs } from "../blobs";
import { saveClaimedOriginal, saveOriginalFile } from "../book-import/commit";
import { openWebFilePicker, pickOrCancel } from "../book-import/sources/pick-dialog";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { canKeepOriginals } from "../originals";
import { applySnapshot, invalidateMergedData, type SnapshotCounts } from "../sync/apply-snapshot";
import {
	type AccountTombstones,
	fetchAccountTombstones,
	resetSessionPushWatermark,
	resetSessionTombstoneWatermark,
	scheduleSyncPush,
	withSyncLock,
} from "../sync/index";
import { restorePageMarks } from "../sync/page-mark-sync";
import { ontoHeldRevisions } from "./held-revisions";
import { MAX_BACKUP_BYTES } from "./limits";
import { BackupReadError, type OpenedBackup, openBackup } from "./read-backup";

export type RestorePreview = {
	fileName: string;
	bytes: number;
	exportedAt: number;
	books: number;
	newBooks: number;
	highlights: number;
	sessions: number;
};

/** What a restore did beyond the merge: the original files, and what it could not bring back. */
export type RestoreFileCounts = {
	/** Rows the backup holds that are invalid, left out. */
	rejected: number;
	imagesFailed: number;
	originalsRestored: number;
	/** Native: original files that were damaged, over the import size or failed to write. */
	originalsFailed: number;
	/** Web: original files the backup holds, which the web app does not keep. */
	originalsNotKept: number;
};

export type RestoreSummary = SnapshotCounts &
	RestoreFileCounts & {
		fileName: string;
		/** Titles of the books `heldBack` counts: nothing of them was restored. */
		heldBackTitles: string[];
		/** Titles of books restored onto another text here, a mark of which landed beside its missing words. */
		approximateTitles: string[];
		/** Titles of the books `originalsFailed` counts. */
		originalsFailedTitles: string[];
	};

export type RestoreJob =
	| { status: "idle" }
	| { status: "opening"; fileName: string }
	| { status: "picked"; preview: RestorePreview }
	| { status: "running"; preview: RestorePreview; book: number; books: number }
	| { status: "done"; summary: RestoreSummary }
	| { status: "failed"; message: string };

let job: RestoreJob = { status: "idle" };
let opened: OpenedBackup | null = null;
const listeners = new Set<() => void>();

function setJob(next: RestoreJob) {
	job = next;
	for (const listener of listeners) listener();
}

export function getRestoreJob(): RestoreJob {
	return job;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useRestoreJob(): RestoreJob {
	return useSyncExternalStore(subscribe, getRestoreJob);
}

const message = (err: unknown) =>
	err instanceof BackupReadError ? err.message : "The backup could not be read.";

// Android reports a zip by any of these, or by none it knows.
const ZIP_TYPES = [
	"application/zip",
	"application/x-zip-compressed",
	"application/x-zip",
	"multipart/x-zip",
	"application/octet-stream",
];
const READ_TIMEOUT_MS = 120_000;
const TOO_LARGE = `This backup is larger than ${MAX_BACKUP_BYTES / 1024 ** 3} GB, too large to restore on this device.`;

async function readPickedFile(path: string, size: number): Promise<Blob> {
	if (size > MAX_BACKUP_BYTES) throw new BackupReadError(TOO_LARGE);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
	let blob: Blob;
	try {
		const res = await fetch(Capacitor.convertFileSrc(path), { signal: controller.signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		blob = await res.blob();
	} catch (err) {
		log.error("backup", "reading the picked file failed:", err);
		throw new BackupReadError("The file could not be read.");
	} finally {
		clearTimeout(timer);
	}
	if (blob.size > MAX_BACKUP_BYTES) throw new BackupReadError(TOO_LARGE);
	return blob;
}

/** Opens the system picker for a zip. Resolves null when the user backs out or the file cannot be read. */
export async function pickBackupFile(): Promise<File | null> {
	try {
		if (Capacitor.isNativePlatform()) {
			const result = await pickOrCancel(() => FilePicker.pickFiles({ types: ZIP_TYPES, limit: 1 }));
			const picked = result.files?.[0];
			if (!picked?.path) return null;
			const blob = await readPickedFile(picked.path, picked.size);
			return new File([blob], picked.name, { type: "application/zip" });
		}
		const [file] = await openWebFilePicker((input) => {
			input.accept = ".zip,application/zip";
		});
		return file ?? null;
	} catch (err) {
		if (err instanceof Error && err.message === "CANCELLED") return null;
		if (err instanceof BackupReadError && job.status !== "running") {
			opened = null;
			setJob({ status: "failed", message: err.message });
			return null;
		}
		throw err;
	}
}

/** Reads the backup's manifest and data and offers the confirm step. */
export async function openBackupFile(file: File): Promise<void> {
	if (job.status === "running") return;
	setJob({ status: "opening", fileName: file.name });
	try {
		const backup = await openBackup(file);
		const local = new Set((await queries.getBooksForSync()).map((b) => b.id));
		opened = backup;
		const { data } = backup;
		const standalone = data.books.filter((b) => !b.seriesId);
		setJob({
			status: "picked",
			preview: {
				fileName: file.name,
				bytes: file.size,
				exportedAt: backup.manifest.exportedAt,
				books: standalone.length,
				newBooks: standalone.filter((b) => !local.has(b.bookId)).length,
				highlights: data.highlights.length,
				sessions: data.readingSessions.length,
			},
		});
	} catch (err) {
		log.error("backup", "open failed:", err);
		opened = null;
		setJob({ status: "failed", message: message(err) });
	}
}

type FileTally = Omit<RestoreFileCounts, "rejected"> & { originalsFailedIds: string[] };

/** Rows by the backup's key; the book is already in, so losing its pictures must not stop the restore. */
async function addImageRows(bookId: string, images: ImportImage[], tally: FileTally) {
	if (images.length === 0) return;
	const written = await queries.addBookImages(bookId, images).catch((err) => {
		log.error("backup", `images for ${bookId} not restored:`, err);
		return 0;
	});
	tally.imagesFailed += images.length - written;
}

async function addBlobs(bookId: string, blobs: PendingBlob[], tally: FileTally) {
	const store = blobBackend();
	if (!store || blobs.length === 0) return;
	tally.imagesFailed += blobs.length - (await storeBookBlobs(bookId, blobs, store));
}

function rekeyAnchors(json: string | null, keyOf: (key: string) => string): string | null {
	if (json === null) return null;
	const anchors = queries.parseImageAnchors(json);
	return JSON.stringify(anchors.map((a) => ({ ...a, key: keyOf(a.key) })));
}

function rekeyMarkup(markup: BookMarkup, keyOf: (key: string) => string): BookMarkup {
	return {
		...markup,
		imageAnchors: markup.imageAnchors.map((a) => ({ ...a, image: keyOf(a.image) })),
	};
}

/** Originals of an open backup that already failed: books sharing one must not stream it again. */
const failedOriginals = new WeakMap<OpenedBackup, Set<string>>();

async function restoreOriginal(backup: OpenedBackup, bookId: string, tally: FileTally) {
	const fileFormat = backup.extras.get(bookId)?.fileFormat;
	if (!fileFormat || !backup.hasOriginal(bookId)) return;
	const failed = failedOriginals.get(backup) ?? new Set<string>();
	failedOriginals.set(backup, failed);
	const claimed = backup.openOriginal(bookId);
	const bytes = claimed ? null : await backup.readOriginal(bookId);
	let path: string | null = null;
	const originalKey = claimed && `${claimed.sha256}.${claimed.extension}`;
	if (claimed && originalKey && !failed.has(originalKey)) {
		path = await saveClaimedOriginal(bookId, claimed, fileFormat);
		if (!path) failed.add(originalKey);
	} else if (bytes) {
		path = await saveOriginalFile(bookId, { bytes, extension: fileFormat }, fileFormat);
	}
	if (path) tally.originalsRestored++;
	else {
		tally.originalsFailed++;
		tally.originalsFailedIds.push(bookId);
	}
}

async function addBookFrom(
	backup: OpenedBackup,
	row: Book,
	tally: FileTally,
): Promise<Book | null> {
	const record = await backup.readBookContent(row.id);
	if (!record) return null;
	const extras = backup.extras.get(row.id);
	const book: Book = {
		...row,
		lastRead: extras?.lastRead ?? row.lastRead,
		fileFormat: extras?.fileFormat ?? row.fileFormat,
		positionUnit: extras?.positionUnit ?? row.positionUnit,
	};
	const { images, failed } = await backup.readBookImages(row.id, record);
	tally.imagesFailed += failed;
	// With a blob store, pictures land there by hash, as an import puts them.
	const hashed = blobBackend() && images.length ? await hashImages(images) : null;
	const keyOf = (key: string) => hashed?.shaOf.get(key) ?? key;
	const markup = record.markup && (hashed ? rekeyMarkup(record.markup, keyOf) : record.markup);
	await queries.addRestoredBookWithContent(book, record.content, {
		coverImage: record.coverImage,
		chapters: record.chapters,
		linkRanges: record.linkRanges,
		imageAnchors: hashed ? rekeyAnchors(record.imageAnchors, keyOf) : record.imageAnchors,
		markup: markup ? serializeBookMarkup(markup) : null,
	});
	if (hashed) await addBlobs(row.id, hashed.blobs, tally);
	else await addImageRows(row.id, images, tally);
	if (canKeepOriginals()) await restoreOriginal(backup, row.id, tally);
	else if (backup.hasOriginal(row.id)) tally.originalsNotKept++;
	return book;
}

/**
 * A book already here at the backup's text: the pictures it lacks and, on a
 * device that keeps none for it, its original file. Nothing it has is replaced,
 * so a restore that stopped partway finishes on the next try.
 */
async function completeBook(backup: OpenedBackup, local: Book, tally: FileTally): Promise<void> {
	if (backup.hasImages(local.id)) await completeImages(backup, local.id, tally);
	if (canKeepOriginals() && !local.filePath) {
		await restoreOriginal(backup, local.id, tally);
	}
}

/**
 * The pictures the local book lacks, each where the book looks for it: a blob
 * when its anchors or markup name the hash, else a row by the backup's key.
 */
async function completeImages(backup: OpenedBackup, bookId: string, tally: FileTally) {
	const have = new Set((await queries.getBookImages(bookId)).map((image) => image.key));
	const record = await backup.readBookContent(bookId);
	if (!record) return;
	const present = new Set(
		record.images
			.filter((image) => have.has(image.key) || (image.sha256 && have.has(image.sha256)))
			.map((image) => image.key),
	);
	if (present.size === record.images.length) return;
	const { images, failed } = await backup.readBookImages(bookId, record, present);
	tally.imagesFailed += failed;
	if (!blobBackend()) return addImageRows(bookId, images, tally);
	const { blobs, shaOf } = await hashImages(images);
	const named = await namedImageKeys(bookId);
	const missing = (sha: string | undefined) => !!sha && !have.has(sha);
	await addBlobs(
		bookId,
		blobs.filter((blob) => named.has(blob.sha256) && missing(blob.sha256)),
		tally,
	);
	const rows = images.filter((image) => {
		const sha = shaOf.get(image.key);
		return missing(sha) && !named.has(sha ?? "");
	});
	await addImageRows(bookId, rows, tally);
}

async function namedImageKeys(bookId: string): Promise<Set<string>> {
	const content = await queries.getBookContent(bookId);
	if (!content) return new Set();
	const markup = content.markup ? parseBookMarkup(content.markup, content.content) : null;
	return new Set([
		...queries.parseImageAnchors(content.imageAnchors).map((a) => a.key),
		...(markup?.imageAnchors.map((a) => a.image) ?? []),
	]);
}

/**
 * The account's rules for a text revision past the first: it takes one only
 * with a hash it already knows. A book it does not hold comes back as a first
 * revision of the same text. `accountBooks` null means no account answered: the
 * backup's revisions stand, since a later sign-in may reach the account that holds them.
 */
function asFirstRevisions(
	data: OpenedBackup["data"],
	localIds: ReadonlySet<string>,
	accountBooks: ReadonlySet<string> | null,
): OpenedBackup["data"] {
	const asFirst = (b: OpenedBackup["data"]["books"][number]) =>
		accountBooks !== null && !b.seriesId && !localIds.has(b.bookId) && !accountBooks.has(b.bookId);
	const books = data.books.map((b) =>
		asFirst(b) ? { ...b, contentRev: FIRST_CONTENT_REV, contentHash: undefined } : b,
	);
	return { ...data, books };
}

/** The backup without what the account has deleted since it was made. */
function withoutAccountDeletes(
	data: OpenedBackup["data"],
	deleted: AccountTombstones,
): { data: OpenedBackup["data"]; dropped: number } {
	const books = data.books.filter(
		(b) => !deleted.bookIds.has(b.bookId) && !(b.seriesId && deleted.seriesIds.has(b.seriesId)),
	);
	const dropped =
		data.books.filter((b) => !b.seriesId).length - books.filter((b) => !b.seriesId).length;
	return {
		data: {
			...data,
			books,
			series: data.series?.filter((s) => !deleted.seriesIds.has(s.seriesId)),
			highlights: data.highlights.filter((h) => !deleted.highlightIds.has(h.highlightId)),
			glossaryEntries: data.glossaryEntries?.filter((g) => !deleted.glossaryIds.has(g.entryId)),
			readingSessions: data.readingSessions?.filter((r) => !deleted.sessionIds.has(r.sessionId)),
		},
		dropped,
	};
}

/** Merges the picked backup into the library: adds and updates, never removes. */
export async function runRestore(): Promise<void> {
	if (job.status !== "picked" || !opened) return;
	const { preview } = job;
	const backup = opened;
	setJob({ status: "running", preview, book: 0, books: backup.data.books.length });
	try {
		let counts: SnapshotCounts | undefined;
		let heldBackTitles: string[] = [];
		let approximateTitles: string[] = [];
		let originalsFailedTitles: string[] = [];
		const tally: FileTally = {
			imagesFailed: 0,
			originalsRestored: 0,
			originalsFailed: 0,
			originalsNotKept: 0,
			originalsFailedIds: [],
		};
		await withSyncLock(async () => {
			const localBooks = await queries.getBooksForSync();
			const have = new Map<string, number>();
			for (const b of localBooks) if (!b.seriesId && !b.deleted) have.set(b.id, b.contentRev);
			for (const b of backup.data.books) {
				if (!b.seriesId && !have.has(b.bookId)) {
					have.set(b.bookId, b.contentRev ?? FIRST_CONTENT_REV);
				}
			}
			const tombstones = await fetchAccountTombstones(
				[...have].map(([id, contentRev]) => ({ id, contentRev })),
			);
			// Before the account's deletes, which drop a deleted book's entry but not its
			// highlights: those still merge here and must count the words held here.
			const placed = await ontoHeldRevisions(
				backup.data,
				localBooks,
				async (id) => (await backup.readBookContent(id))?.content ?? null,
			);
			const { data: kept, dropped } = tombstones
				? withoutAccountDeletes(placed.data, tombstones)
				: { data: placed.data, dropped: 0 };
			const localIds = new Set(localBooks.map((b) => b.id));
			const data = asFirstRevisions(kept, localIds, tombstones?.liveBookIds ?? null);
			const result = await applySnapshot(data, localBooks, {
				source: "backup",
				addBook: (row) => addBookFrom(backup, row, tally),
				completeBook: (local) => completeBook(backup, local, tally),
				onBook: (book, books) => setJob({ status: "running", preview, book, books }),
			});
			await restorePageMarks(backup.pageMarks, result.liveBookIds);
			counts = {
				...result.counts,
				deletedHere: result.counts.deletedHere + dropped,
				heldBack: result.counts.heldBack + placed.unplaced.size,
			};
			const titles = new Map(localBooks.map((b) => [b.id, b.title]));
			const titleOf = (id: string) =>
				titles.get(id) ?? backup.data.books.find((b) => b.bookId === id)?.title ?? id;
			heldBackTitles = [...placed.unplaced, ...result.heldBackIds].map(titleOf);
			approximateTitles = [...placed.approximate].map(titleOf);
			originalsFailedTitles = tally.originalsFailedIds.map(titleOf);
			if (counts.sessionsAdded + counts.sessionsUpdated > 0) {
				// Sessions push from a watermark and restored ones are older than it;
				// reset under the lock so a queued push cannot write the old one back.
				await resetSessionPushWatermark();
				// Session deletes arrive only after their watermark; without the account's
				// list above, a restored session it deleted would otherwise stay for good.
				await resetSessionTombstoneWatermark();
			}
		});
		if (!counts) throw new Error("restore did not run");
		invalidateMergedData();
		scheduleSyncPush();
		setJob({
			status: "done",
			summary: {
				...counts,
				imagesFailed: tally.imagesFailed,
				originalsRestored: tally.originalsRestored,
				originalsFailed: tally.originalsFailed,
				originalsNotKept: tally.originalsNotKept,
				rejected: backup.rejected,
				fileName: preview.fileName,
				heldBackTitles,
				approximateTitles,
				originalsFailedTitles,
			},
		});
	} catch (err) {
		log.error("backup", "restore failed:", err);
		// What was written before the failure stays; show it and push it.
		invalidateMergedData();
		scheduleSyncPush();
		setJob({
			status: "failed",
			message:
				err instanceof BackupReadError
					? err.message
					: "The restore stopped partway. What it restored so far is kept; try again to finish.",
		});
	} finally {
		opened = null;
	}
}

export function resetRestore(): void {
	if (job.status === "running") return;
	opened = null;
	setJob({ status: "idle" });
}
