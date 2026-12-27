import { plainText } from "@lesefluss/book-import";
import { COLLECTION_DESCRIPTION_MAX } from "@lesefluss/core";
import { log } from "../../utils/log";
import {
	collectionLacksDescription,
	fillEmptyCollectionDescription,
} from "../db/queries/collections";
import type { StorageSource } from "./storage-source";

/** Mylar3's series.json, which ComicTagger and Kavita read too: one per series folder. */
export const SERIES_JSON_NAME = "series.json";
export const SERIES_JSON_MAX_BYTES = 64 * 1024;

/** `metadata.description_text` of a series.json, as plain text; null for anything else. */
export function seriesDescriptionOf(bytes: Uint8Array): string | null {
	if (bytes.byteLength > SERIES_JSON_MAX_BYTES) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return null;
	}
	const metadata = (parsed as { metadata?: unknown } | null)?.metadata;
	if (!metadata || typeof metadata !== "object") return null;
	const text = (metadata as { description_text?: unknown }).description_text;
	return typeof text === "string" ? plainText(text, COLLECTION_DESCRIPTION_MAX) : null;
}

/**
 * The description the series.json in a storage folder gives, read only from
 * a bucket: a catalog's folders are feeds, with no files beside the books.
 * Null when there is none or it cannot be read; never throws.
 */
export async function readSeriesDescription(
	source: StorageSource,
	folderPath: string,
	signal?: AbortSignal,
): Promise<string | null> {
	if (source.kind !== "s3") return null;
	const location = source.folderAt(folderPath);
	if (location === null || (location !== "" && !location.endsWith("/"))) return null;
	const file = source.fileAt(`${location}${SERIES_JSON_NAME}`, SERIES_JSON_NAME);
	if (!file) return null;
	try {
		const answer = await source.readBytes(file.href, {
			range: null,
			maxBytes: SERIES_JSON_MAX_BYTES,
			signal,
		});
		return answer.status === 200 && !answer.overflow ? seriesDescriptionOf(answer.bytes) : null;
	} catch {
		return null;
	}
}

/**
 * Fills the folder collection's description from its series.json while it has
 * none; the file is not read once it has one. True when it found one to write.
 */
export async function fillDescriptionFromFolder(
	source: StorageSource,
	folderPath: string,
	collectionId: string,
	signal?: AbortSignal,
): Promise<boolean> {
	try {
		if (!(await collectionLacksDescription(collectionId))) return false;
		const description = await readSeriesDescription(source, folderPath, signal);
		if (!description || signal?.aborted) return false;
		await fillEmptyCollectionDescription(collectionId, description);
		return true;
	} catch (err) {
		log.warn("storage", "series.json description not written:", err);
		return false;
	}
}
