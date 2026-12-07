import JSZip from "jszip";

/**
 * Limits the book-format importer applies to an untrusted file. Each one stops
 * the import with its code before anything is stored; a book is never kept
 * with part of its text.
 */

/** What every entry of an archive may inflate to, together. */
export const MAX_ARCHIVE_INFLATED_BYTES = 512 * 1024 * 1024;
/** What one section of an archive, or one whole TXT, Markdown, HTML or PDF text, may be. */
export const MAX_TEXT_ENTRY_BYTES = 32 * 1024 * 1024;
/** Wall time one import may take, checked between entries, sections and pages. */
export const MAX_IMPORT_MS = 10 * 60 * 1000;

export class ImportLimitError extends Error {
	declare message: "IMPORT_TOO_LARGE" | "IMPORT_TIMEOUT";
}

export function assertDocumentWithinLimit(size: number): void {
	if (size > MAX_TEXT_ENTRY_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
}

interface InflateStream {
	on(event: "data", listener: (chunk: Uint8Array) => void): InflateStream;
	on(event: "error" | "end", listener: () => void): InflateStream;
	pause(): void;
	resume(): void;
}

/** JSZip's own entry record and its streaming reader, both left out of its typings. */
type ZipEntry = JSZip.JSZipObject & {
	_data?: { uncompressedSize?: unknown };
	internalStream(type: "uint8array"): InflateStream;
};

/** JSZip keeps no record for an empty entry, so a missing size counts as 0; any byte it inflates still passes that cap. */
function declaredSize(entry: ZipEntry): number {
	const size = entry._data?.uncompressedSize;
	return typeof size === "number" && size >= 0 ? size : 0;
}

/** Entries epubjs or the importer read whole as text, before any later per-entry check. */
const TEXT_ENTRY = /\.(?:xml|opf|ncx|x?html?|css)$/i;

/**
 * Refuses an archive that inflates past `limit`, before any reader inflates
 * it. The sizes are the ones JSZip itself parses (epubjs reads through JSZip,
 * so a directory cannot read one way here and another way there), and each
 * entry is then inflated as a stream, discarding its bytes, and stopped once
 * it passes its declared size: JSZip checks that size only after inflating
 * all of it. A file JSZip cannot open passes, for the reader to reject.
 */
export async function assertArchiveWithinLimit(
	bytes: ArrayBuffer,
	deadline: ImportDeadline,
	limit = MAX_ARCHIVE_INFLATED_BYTES,
): Promise<void> {
	let zip: JSZip;
	try {
		zip = await JSZip.loadAsync(bytes);
	} catch {
		return;
	}
	const entries = Object.values(zip.files).filter((entry) => !entry.dir) as ZipEntry[];
	let declared = 0;
	for (const entry of entries) {
		const size = declaredSize(entry);
		if (TEXT_ENTRY.test(entry.name) && size > MAX_TEXT_ENTRY_BYTES)
			throw new ImportLimitError("IMPORT_TOO_LARGE");
		declared += size;
	}
	if (!(declared <= limit)) throw new ImportLimitError("IMPORT_TOO_LARGE");
	for (const entry of entries) {
		deadline.check();
		await inflateWithin(entry, declaredSize(entry));
	}
}

function inflateWithin(entry: ZipEntry, cap: number): Promise<void> {
	return new Promise((resolve, reject) => {
		let seen = 0;
		const stream = entry.internalStream("uint8array");
		stream
			.on("data", (chunk) => {
				seen += chunk.length;
				if (seen > cap) {
					stream.pause();
					reject(new ImportLimitError("IMPORT_TOO_LARGE"));
				}
			})
			// A corrupt entry is the reader's to skip, as it does today.
			.on("error", () => resolve())
			.on("end", () => resolve())
			.resume();
	});
}

/** Throws `IMPORT_TIMEOUT` from `check` once `limitMs` has passed on `now` since it was made. */
export class ImportDeadline {
	private readonly endsAt: number;

	constructor(
		private readonly now: () => number = Date.now,
		limitMs = MAX_IMPORT_MS,
	) {
		this.endsAt = now() + limitMs;
	}

	check(): void {
		if (this.now() > this.endsAt) throw new ImportLimitError("IMPORT_TIMEOUT");
	}
}
