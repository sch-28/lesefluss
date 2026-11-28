import path from "node:path";
import { Worker } from "node:worker_threads";
import { app, type BrowserWindow, ipcMain } from "electron";
import { CHANNELS, type DbCall, isDbCall } from "../shared/ipc-contract";
import { senderWindow } from "./ipc";

type Reply = {
	id: number;
	ok: boolean;
	value?: unknown;
	error?: { name: string; message: string };
};

let worker: Worker | null = null;
// A replacement worker opens the database itself: the page opened it once, at start.
let isOpen = false;
let nextId = 1;
const pending = new Map<
	number,
	{ resolve: (value: unknown) => void; reject: (err: Error) => void }
>();

function startWorker(): Worker {
	const next = new Worker(path.join(__dirname, "db-worker.cjs"), {
		workerData: { file: path.join(app.getPath("userData"), "lesefluss.db") },
	});
	next.on("message", ({ id, ok, value, error }: Reply) => {
		const call = pending.get(id);
		if (!call) return;
		pending.delete(id);
		if (ok) call.resolve(value);
		else call.reject(Object.assign(new Error(error?.message), { name: error?.name ?? "Error" }));
	});
	next.on("error", (err) => console.error("db: the database worker failed:", err));
	// A worker that died fails every call that waited on it; the next call starts a new one.
	next.on("exit", () => {
		if (worker === next) worker = null;
		for (const call of pending.values()) call.reject(new Error("db: the database worker stopped"));
		pending.clear();
	});
	return next;
}

function send(message: { call?: DbCall; rollbackIfOpen?: true }): Promise<unknown> {
	if (!worker) {
		worker = startWorker();
		if (isOpen && message.call?.op !== "open") void post({ call: { op: "open" } }).catch(() => {});
	}
	if (message.call?.op === "open") isOpen = true;
	if (message.call?.op === "close" || message.call?.op === "deleteDatabase") isOpen = false;
	return post(message);
}

function post(message: object): Promise<unknown> {
	const id = nextId++;
	return new Promise((resolve, reject) => {
		pending.set(id, { resolve, reject });
		worker?.postMessage({ id, ...message });
	});
}

export function registerDbHandlers(): void {
	ipcMain.handle(CHANNELS.db, (event, call: unknown) => {
		senderWindow(event);
		if (!isDbCall(call)) throw new Error("db: malformed call");
		return send({ call });
	});
}

/**
 * A page that crashes mid-transaction never commits or rolls back: the write it was
 * making must not survive it. A reload needs nothing here: the new page's first call
 * is open(), which drops what the old page left (SqliteHost). Not on the start of a
 * navigation: the old page still runs until the new one commits, and its later
 * statements would land outside the transaction.
 */
export function watchForAbandonedTransactions(win: BrowserWindow): void {
	win.webContents.on("render-process-gone", () => {
		if (!worker) return;
		void send({ rollbackIfOpen: true }).catch((err) => console.warn("db: rollback failed:", err));
	});
}

export async function closeDb(): Promise<void> {
	if (!worker) return;
	await send({ call: { op: "close" } }).catch(() => {});
	await worker.terminate();
}
