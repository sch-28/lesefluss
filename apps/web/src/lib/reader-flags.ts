import { DEFAULT_READER_FLAGS, parseReaderFlags, type ReaderFlags } from "@lesefluss/core";

/**
 * The flags in READER_FLAGS, a JSON value the server validates once at start.
 * Unset or invalid -> every book in the new reader, so a typo in the env can
 * never send the whole library to a reader the flag did not name.
 */
export function readerFlagsFromEnv(raw: string | undefined): ReaderFlags {
	const value = raw?.trim();
	if (!value) return DEFAULT_READER_FLAGS;
	let json: unknown;
	try {
		json = JSON.parse(value);
	} catch {
		json = null;
	}
	const flags = parseReaderFlags(json);
	if (!flags) console.warn("reader-flags: READER_FLAGS is invalid, serving the default");
	return flags ?? DEFAULT_READER_FLAGS;
}
