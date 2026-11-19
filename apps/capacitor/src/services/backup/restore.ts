import { Capacitor } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import { useSyncExternalStore } from "react";
import { log } from "../../utils/log";
import { openWebFilePicker, pickOrCancel } from "../book-import/sources/pick-dialog";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { applySnapshot, invalidateMergedData, type SnapshotCounts } from "../sync/apply-snapshot";
import {
	type AccountTombstones,
	fetchAccountTombstones,
	resetSessionPushWatermark,
	resetSessionTombstoneWatermark,
	scheduleSyncPush,
	withSyncLock,
} from "../sync/index";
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

export type RestoreSummary = SnapshotCounts & { fileName: string };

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

/** Opens the system picker for a zip. Resolves null when the user backs out. */
export async function pickBackupFile(): Promise<File | null> {
	try {
		if (Capacitor.isNativePlatform()) {
			const result = await pickOrCancel(() =>
				FilePicker.pickFiles({ types: ["application/zip"], limit: 1 }),
			);
			const picked = result.files?.[0];
			if (!picked?.path) return null;
			const blob = await (await fetch(Capacitor.convertFileSrc(picked.path))).blob();
			return new File([blob], picked.name, { type: "application/zip" });
		}
		const [file] = await openWebFilePicker((input) => {
			input.accept = ".zip,application/zip";
		});
		return file ?? null;
	} catch (err) {
		if (err instanceof Error && err.message === "CANCELLED") return null;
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

async function addBookFrom(backup: OpenedBackup, row: Book): Promise<Book | null> {
	const record = await backup.readBookContent(row.id);
	if (!record) return null;
	const extras = backup.extras.get(row.id);
	const book: Book = {
		...row,
		lastRead: extras?.lastRead ?? row.lastRead,
		fileFormat: extras?.fileFormat ?? row.fileFormat,
	};
	await queries.addRestoredBookWithContent(book, record.content, {
		coverImage: record.coverImage,
		chapters: record.chapters,
		linkRanges: record.linkRanges,
		imageAnchors: record.imageAnchors,
		wordIndexJson: record.wordIndex,
	});
	const images = await backup.readBookImages(row.id, record);
	if (images.length > 0) {
		// The book is already in; losing its pictures must not stop the restore.
		await queries
			.addBookImages(row.id, images)
			.catch((err) => log.error("backup", `images for ${row.id} not restored:`, err));
	}
	return book;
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
		await withSyncLock(async () => {
			const localBooks = await queries.getBooksForSync();
			const have = new Set(localBooks.filter((b) => !b.seriesId && !b.deleted).map((b) => b.id));
			for (const b of backup.data.books) if (!b.seriesId) have.add(b.bookId);
			const tombstones = await fetchAccountTombstones([...have]);
			const { data, dropped } = tombstones
				? withoutAccountDeletes(backup.data, tombstones)
				: { data: backup.data, dropped: 0 };
			const result = await applySnapshot(data, localBooks, {
				source: "backup",
				addBook: (row) => addBookFrom(backup, row),
				onBook: (book, books) => setJob({ status: "running", preview, book, books }),
			});
			counts = { ...result.counts, deletedHere: result.counts.deletedHere + dropped };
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
		setJob({ status: "done", summary: { ...counts, fileName: preview.fileName } });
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
