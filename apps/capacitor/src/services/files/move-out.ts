import { and, eq } from "drizzle-orm";
import { log } from "../../utils/log";
import type { AttachOutcome } from "../book-import/page-book-link";
import { hasOwnFile } from "../connectors/file-location";
import {
	hasFilePlace,
	type KeepOfflineOptions,
	keepBookOffline,
} from "../connectors/streamed-book";
import { getBook, updateBook } from "../db/queries/books";
import { getOriginalUpload } from "../db/queries/original-uploads";
import { type Book, books } from "../db/schema";
import { startOriginalUpload } from "../sync/original-upload";
import { serverNow } from "../sync/server-clock";
import { getSyncedFiles } from "../sync/synced-files";
import { type ConnectionMoveOptions, moveToConnection } from "./move";
import {
	addPendingRemoval,
	queuingAccount,
	runningAccount,
	runPendingRemovals,
	type StoredObject,
} from "./pending-removals";

/**
 * A book on its way into Lesefluss cloud: from a connection its place clears
 * once the upload is stored, never before, so a stopped upload leaves it
 * where it was; from this device (`connectionId` null) only the device copy
 * the user chose to remove waits for that.
 */
export type PendingLeave = {
	bookId: string;
	connectionId: string | null;
	sha256: string;
	oldFile?: StoredObject;
	/** Remove this device's copy too, once the upload is stored (D10). */
	removeDeviceCopy?: boolean;
	/** As a pending removal's: only the account that started the move finishes it. */
	account?: string;
};

const LEAVES_KEY = "lesefluss:pending-leaves";
const MAX_LEAVES = 200;

function isLeave(value: unknown): value is PendingLeave {
	const v = value as PendingLeave | null;
	return (
		!!v &&
		typeof v.bookId === "string" &&
		(typeof v.connectionId === "string" || v.connectionId === null) &&
		typeof v.sha256 === "string" &&
		(v.removeDeviceCopy === undefined || typeof v.removeDeviceCopy === "boolean") &&
		(v.account === undefined || typeof v.account === "string") &&
		(v.oldFile === undefined ||
			(v.oldFile?.connectionId === v.connectionId && typeof v.oldFile.key === "string"))
	);
}

export function pendingLeaves(): PendingLeave[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(LEAVES_KEY) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter(isLeave) : [];
	} catch {
		return [];
	}
}

function saveLeaves(entries: PendingLeave[]): void {
	try {
		if (entries.length === 0) localStorage.removeItem(LEAVES_KEY);
		else localStorage.setItem(LEAVES_KEY, JSON.stringify(entries.slice(-MAX_LEAVES)));
	} catch {
		// Without storage the place stays; the book still opens from it.
	}
}

/** A newer move or a stopped upload: the book keeps the place it has. */
export function dropPendingLeave(bookId: string): void {
	saveLeaves(pendingLeaves().filter((e) => e.bookId !== bookId));
}

export type MoveOutDeps = {
	keepOffline(book: Book, options: KeepOfflineOptions): Promise<AttachOutcome>;
	clearPlace(bookId: string, connectionId: string): Promise<void>;
	startUpload(book: Book): Promise<void>;
	cloudHolds(sha256s: readonly string[]): Promise<Set<string>>;
	isUploadOpen(bookId: string): Promise<boolean>;
	pushSync(): Promise<void>;
	/** For copies whose removal waits on no place change, only on the stored upload. */
	runRemovals(due: ReadonlyMap<string, null>): Promise<void>;
	toConnection: typeof moveToConnection;
};

/** Only while the book is still at `connectionId`: a later move or pull keeps its own place. */
export async function clearPlace(bookId: string, connectionId: string): Promise<void> {
	await updateBook(
		bookId,
		{ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: serverNow() },
		undefined,
		{
			isDeviceLocal: true,
			onlyIf: and(
				eq(books.deleted, false),
				eq(books.isCopy, false),
				eq(books.sourceConnectorId, connectionId),
			),
		},
	);
}

const defaultDeps: MoveOutDeps = {
	keepOffline: keepBookOffline,
	clearPlace,
	startUpload: startOriginalUpload,
	async cloudHolds(sha256s) {
		const listed = new Set((await getSyncedFiles()).files.map((f) => f.sha256));
		return new Set(sha256s.filter((sha) => listed.has(sha)));
	},
	isUploadOpen: async (bookId) => !!(await getOriginalUpload(bookId)),
	async pushSync() {
		const { pushSync } = await import("../sync");
		await pushSync();
	},
	runRemovals: runPendingRemovals,
	toConnection: moveToConnection,
};

const failed = (code: string) => new Error(code);

const KEEP_REFUSED: Record<Exclude<AttachOutcome, "attached">, string> = {
	different: "MOVE_FETCHED_DIFFERENT",
	gone: "MOVE_GONE",
};

type Fetch = Pick<KeepOfflineOptions, "signal" | "onProgress">;

/** The book at its place in a connection, with its file on this device: kept already, or downloaded now. */
async function withDeviceFile(
	bookId: string,
	{ signal, onProgress }: Fetch,
	deps: MoveOutDeps,
): Promise<{ book: Book; connectionId: string; fetched: boolean }> {
	const book = await getBook(bookId);
	if (!book || !hasOwnFile(book) || !hasFilePlace(book) || !book.sourceSha256)
		throw failed("MOVE_GONE");
	const connectionId = book.sourceConnectorId ?? "";
	if (book.filePath) return { book, connectionId, fetched: false };
	const outcome = await deps.keepOffline(book, { signal, onProgress });
	if (outcome !== "attached") throw failed(KEEP_REFUSED[outcome]);
	if (signal?.aborted) throw failed("CANCELLED");
	const kept = await getBook(bookId);
	if (!kept?.filePath || kept.sourceConnectorId !== connectionId) throw failed("MOVE_GONE");
	return { book: kept, connectionId, fetched: true };
}

function oldFileOf(book: Book, removeOld: boolean): StoredObject | undefined {
	return removeOld && book.sourceConnectorId && book.sourcePath
		? { connectionId: book.sourceConnectorId, key: book.sourcePath }
		: undefined;
}

export type MoveOutOptions = Fetch & { removeOld: boolean; removeDeviceCopy?: boolean };

/**
 * A connection's book to this device only (LESE-397.4): its file is here
 * first, then its place clears. Other devices can no longer open the file.
 */
export async function moveOutToDevice(
	bookId: string,
	{ removeOld, signal, onProgress }: MoveOutOptions,
	deps: MoveOutDeps = defaultDeps,
): Promise<"moved"> {
	const { book, connectionId } = await withDeviceFile(bookId, { signal, onProgress }, deps);
	dropPendingLeave(bookId);
	await deps.clearPlace(bookId, connectionId);
	const oldFile = oldFileOf(book, removeOld);
	if (oldFile)
		await addPendingRemoval({
			bookId,
			connectionId: null,
			// biome-ignore lint/style/noNonNullAssertion: withDeviceFile checked it.
			sha256: book.sourceSha256!,
			device: false,
			cloud: false,
			oldFile,
		});
	await deps.pushSync().catch(() => {});
	return "moved";
}

/**
 * A connection's book into Lesefluss cloud: from its file here (downloaded
 * first when it is not), uploaded like Sync this file; the place clears only
 * once the upload is stored (`finishPendingLeaves`).
 */
export async function moveOutToCloud(
	bookId: string,
	{ removeOld, removeDeviceCopy, signal, onProgress }: MoveOutOptions,
	deps: MoveOutDeps = defaultDeps,
): Promise<"uploading"> {
	const { book, connectionId } = await withDeviceFile(bookId, { signal, onProgress }, deps);
	const oldFile = oldFileOf(book, removeOld);
	await deps.startUpload(book);
	// After the start: a leave without an open upload is a stopped one. An upload stored before this line is finished by the next sync.
	await saveLeave({
		bookId,
		connectionId,
		// biome-ignore lint/style/noNonNullAssertion: withDeviceFile checked it.
		sha256: book.sourceSha256!,
		...(oldFile ? { oldFile } : {}),
		...(removeDeviceCopy ? { removeDeviceCopy } : {}),
	});
	return "uploading";
}

/**
 * This device's copy of a book being uploaded from here goes once Lesefluss
 * cloud holds the file, never before (D10). Call after the upload started.
 */
export function removeDeviceCopyOnceStored(bookId: string, sha256: string): Promise<void> {
	return saveLeave({ bookId, connectionId: null, sha256, removeDeviceCopy: true });
}

async function saveLeave(entry: Omit<PendingLeave, "account">): Promise<void> {
	const owned: PendingLeave = { ...entry, ...(await queuingAccount()) };
	saveLeaves([...pendingLeaves().filter((e) => e.bookId !== owned.bookId), owned]);
}

/**
 * A connection's book into another connection: as from this device, with its
 * file downloaded first when it is not here, and that download dropped again
 * once the move is carried.
 */
export async function moveBetweenConnections(
	bookId: string,
	connectionId: string,
	{
		removeOld,
		signal,
		onProgress,
		folder,
		keepDeviceCopy,
	}: MoveOutOptions & Partial<Pick<ConnectionMoveOptions, "folder" | "keepDeviceCopy">>,
	moveProgress: ConnectionMoveOptions["onProgress"],
	deps: MoveOutDeps = defaultDeps,
): Promise<"moved"> {
	const { book, fetched } = await withDeviceFile(bookId, { signal, onProgress }, deps);
	dropPendingLeave(bookId);
	const oldFile = oldFileOf(book, removeOld);
	return deps.toConnection(bookId, connectionId, {
		keepDeviceCopy: keepDeviceCopy ?? !fetched,
		...(oldFile ? { oldFile } : {}),
		...(folder !== undefined ? { folder } : {}),
		signal,
		onProgress: moveProgress,
	});
}

let finishing: Promise<void> | null = null;

/**
 * Clears the place of each book whose upload into Lesefluss cloud is stored,
 * after the upload or a later sync. A book moved again meanwhile keeps its
 * new place; one whose upload is gone (stopped) keeps the old one.
 */
export function finishPendingLeaves(deps: MoveOutDeps = defaultDeps): Promise<void> {
	finishing ??= finishAll(deps).finally(() => {
		finishing = null;
	});
	return finishing;
}

async function finishAll(deps: MoveOutDeps): Promise<void> {
	const account = await runningAccount();
	if (account === null) return;
	const leaves = pendingLeaves().filter((e) => e.account === account);
	if (leaves.length === 0) return;
	let stored: Set<string>;
	try {
		stored = await deps.cloudHolds(leaves.map((e) => e.sha256));
	} catch (err) {
		log.warn("files", "can't tell which moves into Lesefluss cloud are stored:", err);
		return;
	}
	let cleared = false;
	const fromDevice = new Map<string, null>();
	for (const entry of leaves) {
		if ((await runningAccount()) !== account) break;
		try {
			if (!stored.has(entry.sha256)) {
				if (await deps.isUploadOpen(entry.bookId)) continue;
				// The upload may have been stored after the list above was fetched.
				const storedSince = await deps.cloudHolds([entry.sha256]);
				if (!storedSince.has(entry.sha256)) {
					dropPendingLeave(entry.bookId);
					continue;
				}
			}
			const book = await getBook(entry.bookId);
			if (
				book &&
				!book.deleted &&
				(book.sourceConnectorId ?? null) === entry.connectionId &&
				book.sourceSha256 === entry.sha256
			) {
				const oldFile = entry.oldFile?.key === book.sourcePath ? entry.oldFile : undefined;
				const device = !!entry.removeDeviceCopy;
				if (entry.connectionId !== null) {
					await deps.clearPlace(entry.bookId, entry.connectionId);
					cleared = true;
				} else if (device) fromDevice.set(entry.bookId, null);
				if (oldFile || device)
					await addPendingRemoval(
						{
							bookId: entry.bookId,
							connectionId: null,
							sha256: entry.sha256,
							device,
							cloud: false,
							...(oldFile ? { oldFile } : {}),
						},
						account ? { account } : {},
					);
			}
			dropPendingLeave(entry.bookId);
		} catch (err) {
			log.warn("files", `place of ${entry.bookId} clears on the next try:`, err);
		}
	}
	if (cleared) await deps.pushSync().catch(() => {});
	if (fromDevice.size > 0) await deps.runRemovals(fromDevice).catch(() => {});
}
