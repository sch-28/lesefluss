import type { BookPayload } from "@lesefluss/book-import";
import { type StorageFile, type StorageSource, sourceIdentityOf } from "./storage-source";

/** The cover dominates an entry; it is stored at most ~30 KB. */
const MAX_ENTRIES = 300;
const MAX_COVER_CHARS = 8 * 1024 * 1024;

/**
 * What a streamed parse of a storage file found (title, pages, cover), kept
 * in memory so a preview's reads are not repeated by the import. Keyed by the
 * listed size too: a file replaced under the same name is parsed again.
 */
const entries = new Map<string, BookPayload>();
let coverChars = 0;

const keyOf = (source: Pick<StorageSource, "connectorId">, file: StorageFile) =>
	`${source.connectorId}\n${sourceIdentityOf(file.sourcePath)}\n${file.size ?? "?"}`;

const charsOf = (payload: BookPayload) =>
	(payload.coverImage?.length ?? 0) + (payload.description?.length ?? 0);

export function cachedStage(
	source: Pick<StorageSource, "connectorId">,
	file: StorageFile,
): BookPayload | null {
	const key = keyOf(source, file);
	const payload = entries.get(key);
	if (!payload) return null;
	entries.delete(key);
	entries.set(key, payload);
	return { ...payload };
}

export function rememberStage(
	source: Pick<StorageSource, "connectorId">,
	file: StorageFile,
	payload: BookPayload,
): void {
	if (!file.sourcePath) return;
	const key = keyOf(source, file);
	const old = entries.get(key);
	if (old) {
		coverChars -= charsOf(old);
		entries.delete(key);
	}
	entries.set(key, { ...payload, original: null });
	coverChars += charsOf(payload);
	for (const [oldest, dropped] of entries) {
		if (entries.size <= MAX_ENTRIES && coverChars <= MAX_COVER_CHARS) break;
		entries.delete(oldest);
		coverChars -= charsOf(dropped);
	}
}

/** Forgets what was read of a file, at any size: it was replaced. */
export function forgetStage(connectorId: string, sourcePath: string): void {
	const prefix = `${connectorId}\n${sourceIdentityOf(sourcePath)}\n`;
	for (const [key, dropped] of entries) {
		if (!key.startsWith(prefix)) continue;
		entries.delete(key);
		coverChars -= charsOf(dropped);
	}
}

export function clearStagedCache(): void {
	entries.clear();
	coverChars = 0;
}
