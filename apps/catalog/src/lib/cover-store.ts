import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CachedCover, COVER_TYPES, type CoverStore } from "./cover-cache.js";
import { captureException } from "./error-tracking.js";

/** One file per catalog book bounds the count; this bounds the bytes should every cover grow. */
export const MAX_CACHE_BYTES = 4 * 1024 * 1024 * 1024;

/** Web-novel cover URLs have no fixed count, so their own store keeps them from evicting the catalog's. */
export const MAX_WEB_COVER_CACHE_BYTES = 512 * 1024 * 1024;

const COVER_SUFFIX = ".cover";
const TEMP_SUFFIX = ".tmp";
const STALE_TEMP_MS = 10 * 60 * 1000;

type Header = { coverUrl: string; contentType: string; size: number };

/**
 * Covers on disk, one file each: a JSON header line, then the image bytes; the file's mtime is
 * the fetch time. File names are hashes of the book id, so no id or URL ever becomes a path.
 * A cover is written to a temp file and renamed into place, so a crash never leaves a torn cover.
 * Only this process writes the directory: the size total and the eviction order live in memory,
 * seeded once from the directory.
 */
export function diskCoverStore(dir: string, maxBytes = MAX_CACHE_BYTES): CoverStore {
	// Oldest fetch first: a put or touch re-inserts its entry at the end, so eviction takes from the front.
	const index = new Map<string, { size: number }>();
	let total = 0;
	let warnedEvicting = false;
	const ready = seed();

	async function seed() {
		try {
			await mkdir(dir, { recursive: true });
			const found: Array<{ name: string; size: number; mtimeMs: number }> = [];
			for (const name of await readdir(dir)) {
				const path = join(dir, name);
				const st = await stat(path).catch(() => null);
				if (name.endsWith(TEMP_SUFFIX)) {
					// A younger temp file may be a write of the instance a rolling deploy is replacing.
					if (st && Date.now() - st.mtimeMs > STALE_TEMP_MS) await unlink(path).catch(() => {});
					continue;
				}
				if (!name.endsWith(COVER_SUFFIX)) continue;
				if (st?.isFile()) found.push({ name, size: st.size, mtimeMs: st.mtimeMs });
			}
			found.sort((a, b) => a.mtimeMs - b.mtimeMs);
			for (const { name, size } of found) {
				index.set(name, { size });
				total += size;
			}
		} catch (err) {
			console.error(`[covers] cache dir ${dir} unusable:`, err);
			captureException(err, { tags: { area: "covers" } });
		}
	}

	function forget(name: string) {
		const entry = index.get(name);
		if (!entry) return;
		index.delete(name);
		total -= entry.size;
	}

	/** Expects the incoming cover already counted in `total`. */
	async function evictFor(name: string) {
		const replaced = index.get(name)?.size ?? 0;
		const victims: string[] = [];
		for (const [victim, entry] of index) {
			if (total - replaced <= maxBytes) break;
			if (victim === name) continue;
			index.delete(victim);
			total -= entry.size;
			victims.push(victim);
		}
		if (victims.length === 0) return;
		if (!warnedEvicting) {
			warnedEvicting = true;
			console.warn(`[covers] cache reached ${maxBytes} bytes, evicting the oldest covers`);
		}
		await Promise.all(victims.map((victim) => unlink(join(dir, victim)).catch(() => {})));
	}

	return {
		async read(bookId) {
			await ready;
			const name = fileName(bookId);
			if (!index.has(name)) return null;
			let data: Buffer;
			let fetchedAt: Date;
			try {
				const file = await open(join(dir, name));
				try {
					fetchedAt = (await file.stat()).mtime;
					data = await file.readFile();
				} finally {
					await file.close();
				}
			} catch (err) {
				if (isMissing(err)) forget(name);
				else captureException(err, { tags: { area: "covers" }, extra: { bookId } });
				return null;
			}
			const cover = decode(data, fetchedAt);
			if (!cover) {
				forget(name);
				await unlink(join(dir, name)).catch(() => {});
			}
			return cover;
		},

		async put(bookId, cover) {
			await ready;
			const name = fileName(bookId);
			const data = encode(cover);
			if (data.byteLength > maxBytes)
				throw new Error(`cover of ${data.byteLength} bytes exceeds the cache`);
			// Counted before the write, so concurrent puts evict for each other instead of overshooting.
			total += data.byteLength;
			await evictFor(name);
			const temp = join(dir, `${name}.${randomUUID()}${TEMP_SUFFIX}`);
			try {
				await writeFile(temp, data);
				await utimes(temp, cover.fetchedAt, cover.fetchedAt);
				await rename(temp, join(dir, name));
			} catch (err) {
				total -= data.byteLength;
				await unlink(temp).catch(() => {});
				throw err;
			}
			forget(name);
			index.set(name, { size: data.byteLength });
		},

		async touch(bookId, fetchedAt) {
			await ready;
			const name = fileName(bookId);
			const entry = index.get(name);
			if (!entry) return;
			try {
				await utimes(join(dir, name), fetchedAt, fetchedAt);
			} catch (err) {
				if (isMissing(err)) return forget(name);
				throw err;
			}
			// An eviction or a put during the await already replaced or dropped this entry.
			if (index.get(name) !== entry) return;
			index.delete(name);
			index.set(name, entry);
		},
	};
}

function fileName(bookId: string): string {
	return `${createHash("sha256").update(bookId).digest("hex")}${COVER_SUFFIX}`;
}

function encode(cover: CachedCover): Buffer {
	const header: Header = {
		coverUrl: cover.coverUrl,
		contentType: cover.contentType,
		size: cover.bytes.byteLength,
	};
	return Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), cover.bytes]);
}

function decode(data: Buffer, fetchedAt: Date): CachedCover | null {
	const newline = data.indexOf(0x0a);
	if (newline < 0) return null;
	let header: Partial<Header> | null;
	try {
		header = JSON.parse(data.subarray(0, newline).toString("utf8"));
	} catch {
		return null;
	}
	const bytes = new Uint8Array(data.subarray(newline + 1));
	if (
		typeof header?.coverUrl !== "string" ||
		typeof header.contentType !== "string" ||
		!COVER_TYPES.has(header.contentType) ||
		header.size !== bytes.byteLength ||
		bytes.byteLength === 0
	) {
		return null;
	}
	return { coverUrl: header.coverUrl, contentType: header.contentType, bytes, fetchedAt };
}

function isMissing(err: unknown): boolean {
	return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}
