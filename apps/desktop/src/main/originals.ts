import path from "node:path";
import { app, dialog, ipcMain, protocol } from "electron";
import {
	CHANNELS,
	type ImportedOriginal,
	isOriginalsCall,
	type OriginalsCall,
	type OriginalsImportProgress,
} from "../shared/ipc-contract";
import { DEV_URL } from "./dev-env";
import { e2eImportChunkDelayMs, e2eRecordOriginalRequest, isE2E } from "./e2e-hooks";
import { senderWindow } from "./ipc";
import {
	answerOriginal,
	createOriginalsStore,
	OriginalsError,
	type OriginalsStore,
	PART_MAX_BYTES,
} from "./originals-store";
import { APP_ORIGIN, ORIGINAL_SCHEME } from "./protocol";

/** One per dropped or picked file in turn; a second covers an overlap, more would be a runaway page. */
const MAX_RUNNING_IMPORTS = 2;
/** Larger appends come in pieces from the app (services/originals/desktop.ts). */
const APPEND_MAX_BYTES = 16 * 1024 * 1024;
const IMPORT_ID = /^[A-Za-z0-9._-]{1,64}$/;

let store: OriginalsStore | null = null;

// Lazily: userData is redirected (e2e, dev) before anything calls this.
export function originals(): OriginalsStore {
	store ??= createOriginalsStore(path.join(app.getPath("userData"), "originals"));
	return store;
}

function pageOrigin(): string {
	if (!DEV_URL) return APP_ORIGIN;
	try {
		return new URL(DEV_URL).origin;
	} catch {
		return APP_ORIGIN;
	}
}

export function installOriginalsProtocolHandler(): void {
	const origin = pageOrigin();
	const onServed = isE2E() ? e2eRecordOriginalRequest : undefined;
	protocol.handle(ORIGINAL_SCHEME, (request) =>
		answerOriginal(originals(), request, { pageOrigin: origin, onServed }),
	);
}

function nameOf(call: OriginalsCall): string {
	if (call.name === undefined) throw new OriginalsError("BAD_NAME");
	return call.name;
}

function runCall(call: OriginalsCall): Promise<unknown> {
	const s = originals();
	switch (call.op) {
		case "has":
			return s.has(nameOf(call), call.size);
		case "size":
			return s.size(nameOf(call));
		case "list":
			return s.list();
		case "remove":
			return s.remove(nameOf(call));
		case "rename":
		case "commit":
			if (call.to === undefined) throw new OriginalsError("BAD_NAME");
			return s.rename(nameOf(call), call.to);
		case "begin":
			return s.begin();
		case "append":
			if (!call.bytes || call.bytes.byteLength > APPEND_MAX_BYTES)
				throw new Error("originals: append needs at most 16 MB of bytes");
			return s.append(nameOf(call), call.bytes);
		case "abort":
			return s.abort(nameOf(call));
		case "freeBytes":
			return s.freeBytes();
	}
}

const runningImports = new Map<string, AbortController>();

function importOf(payload: unknown): { path: string; id: string; maxBytes: number } {
	const p = payload as { path?: unknown; id?: unknown; maxBytes?: unknown } | null;
	if (
		typeof p?.path !== "string" ||
		typeof p.id !== "string" ||
		!IMPORT_ID.test(p.id) ||
		!Number.isSafeInteger(p.maxBytes) ||
		(p.maxBytes as number) <= 0
	) {
		throw new Error("originals: bad import request");
	}
	return {
		path: p.path,
		id: p.id,
		maxBytes: Math.min(p.maxBytes as number, PART_MAX_BYTES),
	};
}

/** A file name for the save dialog: no folders, no characters a file system refuses. */
function safeFileName(value: unknown): string {
	const name = typeof value === "string" ? path.basename(value) : "";
	const cleaned = name
		.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
		.trim()
		.slice(0, 160);
	return cleaned || "book";
}

export function registerOriginalsHandlers(): void {
	ipcMain.handle(CHANNELS.originals, (event, payload: unknown) => {
		senderWindow(event);
		if (!isOriginalsCall(payload)) throw new Error("originals: bad call");
		return runCall(payload);
	});
	ipcMain.handle(
		CHANNELS.originalsImport,
		async (event, payload: unknown): Promise<ImportedOriginal> => {
			senderWindow(event);
			const request = importOf(payload);
			if (runningImports.has(request.id)) throw new Error("originals: import id in use");
			if (runningImports.size >= MAX_RUNNING_IMPORTS)
				throw new Error("originals: too many imports at once");
			const controller = new AbortController();
			runningImports.set(request.id, controller);
			const sender = event.sender;
			// A page that reloads or dies can no longer cancel, nor commit the part.
			const abandon = () => controller.abort();
			const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
				if (details.isMainFrame && !details.isSameDocument) abandon();
			};
			sender.once("destroyed", abandon);
			sender.once("render-process-gone", abandon);
			sender.on("did-start-navigation", onNavigation);
			try {
				return await originals().importFile(request.path, {
					maxBytes: request.maxBytes,
					signal: controller.signal,
					chunkDelayMs: e2eImportChunkDelayMs(),
					onBytes: (bytes) => {
						if (sender.isDestroyed()) return;
						sender.send(CHANNELS.originalsImportProgress, {
							id: request.id,
							bytes,
						} satisfies OriginalsImportProgress);
					},
				});
			} finally {
				runningImports.delete(request.id);
				sender.off("destroyed", abandon);
				sender.off("render-process-gone", abandon);
				sender.off("did-start-navigation", onNavigation);
			}
		},
	);
	ipcMain.handle(CHANNELS.originalsImportCancel, (event, payload: unknown) => {
		senderWindow(event);
		const id = (payload as { id?: unknown } | null)?.id;
		if (typeof id === "string") runningImports.get(id)?.abort();
	});
	ipcMain.handle(CHANNELS.originalsExport, async (event, payload: unknown) => {
		const win = senderWindow(event);
		const p = payload as { name?: unknown; fileName?: unknown } | null;
		if (typeof p?.name !== "string") throw new OriginalsError("BAD_NAME");
		const { canceled, filePath } = await dialog.showSaveDialog(win, {
			defaultPath: path.join(app.getPath("downloads"), safeFileName(p.fileName)),
		});
		if (canceled || !filePath) return "dismissed";
		await originals().exportTo(p.name, filePath);
		return "exported";
	});
}
