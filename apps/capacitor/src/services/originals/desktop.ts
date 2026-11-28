import { type DesktopOriginals, getDesktopBridge } from "../desktop";
import type { ByteSource, OriginalsBackend, PartWriter } from "./paths";
import { fetchRange } from "./range-fetch";

/** Keeps each IPC message small; the main process refuses appends over 16 MB. */
const APPEND_BYTES = 8 * 1024 * 1024;

export const originalUrl = (name: string) => `original://local/${encodeURIComponent(name)}`;

function shell(): DesktopOriginals {
	const originals = getDesktopBridge()?.originals;
	if (!originals) throw new Error("PAGE_FILES_UNSUPPORTED");
	return originals;
}

async function begin(): Promise<PartWriter> {
	const part = await shell().begin();
	return {
		async append(chunk) {
			for (let offset = 0; offset < chunk.byteLength; offset += APPEND_BYTES) {
				await shell().append(part, chunk.subarray(offset, offset + APPEND_BYTES));
			}
		},
		commit: async (name) => shell().commit(part, name),
		abort: async () => shell().abort(part),
	};
}

async function open(name: string): Promise<ByteSource> {
	const size = await shell().size(name);
	const url = originalUrl(name);
	return {
		size,
		read: (offset, length, signal) => fetchRange(url, offset, length, { size, signal }),
	};
}

/**
 * The desktop's originals store: files in the main process's userData/originals
 * (apps/desktop/src/main/originals.ts), written over IPC and read by ranges over
 * original://, so a page book never crosses into the page whole.
 */
export const desktopBackend: OriginalsBackend = {
	has: async (name, size) => shell().has(name, size),
	begin,
	async write(name, bytes) {
		const writer = await begin();
		try {
			await writer.append(new Uint8Array(bytes));
			await writer.commit(name);
		} catch (err) {
			await writer.abort().catch(() => {});
			throw err;
		}
	},
	async read(name) {
		const res = await fetch(originalUrl(name)).catch(() => null);
		if (!res?.ok) throw new Error("FILE_READ_FAILED");
		return res.arrayBuffer();
	},
	remove: async (name) => shell().remove(name),
	list: async () => shell().list(),
	size: async (name) => shell().size(name),
	readRange: (name, offset, length) => fetchRange(originalUrl(name), offset, length),
	open,
	rename: async (from, to) => shell().rename(from, to),
};
