import { App } from "@capacitor/app";
import { TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { useSyncExternalStore } from "react";
import { IS_WEB } from "../../utils/platform";
import { readOriginalFile } from "../book-import/sources/read-file";
import { openOriginal } from "../originals";
import { withSyncLock } from "../sync/index";
import { type ArchiveChannel, BackupArchive, openArchiveChannel } from "./archive-client";
import { type BackupSink, createNativeSink, createWebSink } from "./sinks";
import { type BackupProgress, writeBackup } from "./write-backup";

export type BackupJob =
	| { status: "idle" }
	| { status: "running"; progress: BackupProgress }
	| { status: "done"; fileName: string; bytes: number }
	| { status: "failed"; message: string };

export type BackupDeps = {
	createSink: (fileName: string) => BackupSink;
	openChannel: () => Promise<ArchiveChannel>;
	/** Holds sync off for the whole read, so the archive is one snapshot. */
	exclusive: <T>(fn: () => Promise<T>) => Promise<T>;
	appVersion: () => Promise<string>;
	readOriginal?: (filePath: string) => Promise<ArrayBuffer>;
	now: () => Date;
};

/**
 * A stored original read whole for the archive; one over the text import limit
 * (a large page file) is left out, as reading it whole could exhaust the WebView.
 * A book with text keeps its text; a page book keeps only its row and place.
 */
export async function readOriginalForBackup(filePath: string): Promise<ArrayBuffer> {
	const { size } = await openOriginal(filePath);
	if (size > TEXT_IMPORT_MAX_BYTES) throw new Error("ORIGINAL_TOO_LARGE");
	return readOriginalFile(filePath);
}

const defaultDeps = (): BackupDeps => ({
	createSink: IS_WEB ? createWebSink : createNativeSink,
	openChannel: openArchiveChannel,
	exclusive: withSyncLock,
	appVersion: () =>
		App.getInfo()
			.then((info) => info.version)
			.catch(() => "web"),
	readOriginal: readOriginalForBackup,
	now: () => new Date(),
});

const pad = (n: number) => String(n).padStart(2, "0");

export function backupFileName(date: Date): string {
	return `lesefluss-backup-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.zip`;
}

/*
 * The job lives outside React so it keeps running, and keeps its result, when the
 * Export page unmounts: the user is told they can keep using the app.
 */
let job: BackupJob = { status: "idle" };
let controller: AbortController | null = null;
let sink: BackupSink | null = null;
let running: Promise<void> | null = null;
const listeners = new Set<() => void>();

function setJob(next: BackupJob) {
	job = next;
	for (const listener of listeners) listener();
}

export function getBackupJob(): BackupJob {
	return job;
}

export function subscribeBackupJob(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useBackupJob(): BackupJob {
	return useSyncExternalStore(subscribeBackupJob, getBackupJob);
}

/** Resolves once the job has ended and, when done, been handed to the user. A start while one runs is a no-op. */
export function startBackup(deps: BackupDeps = defaultDeps()): Promise<void> {
	if (job.status === "running") return Promise.resolve();
	const run = runBackup(deps).finally(() => {
		if (running === run) running = null;
	});
	running = run;
	return run;
}

async function runBackup(deps: BackupDeps): Promise<void> {
	const previous = sink;
	const now = deps.now();
	const fileName = backupFileName(now);
	const ownController = new AbortController();
	const ownSink = deps.createSink(fileName);
	controller = ownController;
	sink = ownSink;
	setJob({ status: "running", progress: { book: 0, books: 0, bytes: 0 } });
	let channel: ArchiveChannel | null = null;
	let archive: BackupArchive | null = null;
	try {
		// Same file name on the same day: the old file must go before the new one is written.
		await previous?.discard();
		channel = await deps.openChannel();
		const ownArchive = new BackupArchive(channel, ownSink, ownController.signal);
		archive = ownArchive;
		await ownArchive.open(fileName, now);
		const appVersion = await deps.appVersion();
		await deps.exclusive(() =>
			writeBackup(ownArchive, {
				appVersion,
				now,
				signal: ownController.signal,
				readOriginal: deps.readOriginal,
				onProgress: (progress) => {
					if (!ownController.signal.aborted) setJob({ status: "running", progress });
				},
			}),
		);
		const bytes = await ownArchive.finish();
		ownController.signal.throwIfAborted();
		setJob({ status: "done", fileName, bytes });
	} catch (err) {
		await archive?.abort();
		await ownSink.discard();
		if (sink === ownSink) sink = null;
		if (ownController.signal.aborted) {
			setJob({ status: "idle" });
			return;
		}
		setJob({ status: "failed", message: err instanceof Error ? err.message : String(err) });
		return;
	} finally {
		channel?.close();
		if (controller === ownController) controller = null;
	}
	await deliverBackup();
}

export function cancelBackup(): void {
	controller?.abort();
}

/**
 * For sign-out and account deletion: they wait on the sync lock a running export
 * holds, and the archive of the account that is leaving must not stay offered.
 */
export async function abandonBackup(): Promise<void> {
	controller?.abort();
	await running?.catch(() => undefined);
	await resetBackup();
}

/** Hands the finished zip to the user again: a download on the web, the share sheet on Android. */
export async function deliverBackup(): Promise<boolean> {
	if (job.status !== "done" || !sink) return false;
	return sink.deliver();
}

/** Forgets a finished or failed job so the page offers a fresh export. */
export async function resetBackup(): Promise<void> {
	if (job.status === "running") return;
	await sink?.discard();
	sink = null;
	setJob({ status: "idle" });
}
