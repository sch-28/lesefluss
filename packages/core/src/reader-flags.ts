import { z } from "zod";

/**
 * The remote reader flag (LESE-92.11): which reader opens a book, served by
 * `GET /api/reader-flags` and kept by the app as the last good value. It can
 * only send books back to the legacy reader; turning the new reader on stays
 * the labs setting's call.
 */
export type ReaderKind = "new" | "legacy";

const readerFlagsSchema = z.object({
	v: z.number().int().nonnegative(),
	readerDefault: z.enum(["new", "legacy"]),
	legacy: z.object({
		contentHashes: z.array(z.string().min(1).max(128)).max(5000),
		originKeyPrefixes: z.array(z.string().min(1).max(512)).max(500),
		formatVersionBelow: z.number().int().positive().optional(),
	}),
});

export type ReaderFlags = z.infer<typeof readerFlagsSchema>;

/** Every book in the new reader: what a missing or invalid flag stands for. */
export const DEFAULT_READER_FLAGS: ReaderFlags = {
	v: 0,
	readerDefault: "new",
	legacy: { contentHashes: [], originKeyPrefixes: [] },
};

export function parseReaderFlags(value: unknown): ReaderFlags | null {
	const parsed = readerFlagsSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

/** What the flag matches a book by; `formatVersion` 0 for a book without markup. */
export type ReaderFlagBook = {
	contentHash: string | null;
	originKey: string | null;
	formatVersion: number;
};

export function remoteReaderFor(flags: ReaderFlags, book: ReaderFlagBook): ReaderKind {
	const { contentHashes, originKeyPrefixes, formatVersionBelow } = flags.legacy;
	if (book.contentHash && contentHashes.includes(book.contentHash)) return "legacy";
	const { originKey } = book;
	if (originKey && originKeyPrefixes.some((prefix) => originKey.startsWith(prefix))) {
		return "legacy";
	}
	if (formatVersionBelow !== undefined && book.formatVersion < formatVersionBelow) return "legacy";
	return flags.readerDefault;
}
