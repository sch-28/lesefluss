import { Capacitor } from "@capacitor/core";
import { dictionariesDirectory, hasOpfsApi } from "../db/driver/web/opfs-layout";
import { dataDirFileStore } from "../originals/native";
import type { OriginalsBackend, PartWriter } from "../originals/paths";
import { opfsFileStore } from "../originals/web";
import { DictionaryError } from "./stardict/errors";

/** `dictionaries/` under Directory.Data on native, under `/lesefluss` in OPFS on web. */
export const DICTIONARIES_DIR = "dictionaries";

let store: OriginalsBackend | null | undefined;

/** Null on a web build without OPFS, which cannot keep a dictionary. */
export function dictionaryStore(): OriginalsBackend | null {
	if (store === undefined) {
		if (Capacitor.isNativePlatform()) store = dataDirFileStore(DICTIONARIES_DIR);
		else store = hasOpfsApi() ? opfsFileStore(dictionariesDirectory) : null;
	}
	return store;
}

/** Every stored file of a dictionary is named `<id>.<something>`. */
export const dictionaryIdOfFile = (name: string) => {
	const dot = name.indexOf(".");
	return dot < 0 ? name : name.slice(0, dot);
};

export type StoreWriteOptions = {
	maxBytes: number;
	signal?: AbortSignal;
	onBytes?: (written: number) => void;
	checkTime?: () => void;
};

/**
 * Writes a stream into the store under a part name; `finish` names it. Past
 * `maxBytes` the write stops as too large, and on any failure the part goes.
 */
export async function storeWriter(store: OriginalsBackend, options: StoreWriteOptions) {
	const part: PartWriter = await guard(() => store.begin());
	let written = 0;
	return {
		async write(chunk: Uint8Array) {
			if (options.signal?.aborted) throw new DictionaryError("CANCELLED");
			options.checkTime?.();
			written += chunk.byteLength;
			if (written > options.maxBytes) throw new DictionaryError("TOO_LARGE");
			await guard(() => part.append(chunk));
			options.onBytes?.(written);
		},
		async finish(name: string): Promise<number> {
			await guard(() => part.commit(name));
			return written;
		},
		abort: () => part.abort().catch(() => undefined),
	};
}

async function guard<T>(write: () => Promise<T>): Promise<T> {
	try {
		return await write();
	} catch (err) {
		const isFull =
			(err instanceof DOMException && err.name === "QuotaExceededError") ||
			/ENOSPC|No space|QuotaExceeded/i.test(err instanceof Error ? err.message : String(err));
		throw isFull ? new DictionaryError("STORAGE_FULL") : err;
	}
}

/** Pipes `chunks` into a new stored file, removing the part when anything fails. */
export async function storeChunks(
	store: OriginalsBackend,
	chunks: AsyncIterable<Uint8Array>,
	name: string,
	options: StoreWriteOptions,
): Promise<number> {
	const writer = await storeWriter(store, options);
	try {
		for await (const chunk of chunks) await writer.write(chunk);
		return await writer.finish(name);
	} catch (err) {
		await writer.abort();
		throw err;
	}
}
