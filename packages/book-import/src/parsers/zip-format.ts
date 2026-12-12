import { bytesSource } from "../comic/archive";
import type { Parser } from "../types";
import { assertBytes } from "../utils/raw-input";
import { readZipDirectory } from "../utils/zip";
import { cbzParser } from "./cbz";
import { fb2EntryOf, fb2FormatParser } from "./fb2";
import { canParseZip } from "./matchers";

/**
 * A whole zip, told apart by what it holds: exactly one `*.fb2` entry imports
 * as that FB2. Any other `.zip` is refused with `ZIP_NOT_COMIC` as before, and
 * any other `.cbz` stays a comic.
 */
export const zipFormatParser: Parser = {
	id: "zip-format",
	canParse: canParseZip,
	async parse(input, onProgress, options) {
		assertBytes(input);
		const isComicName = /\.cbz$/i.test(input.fileName);
		const entries = await readZipDirectory(bytesSource(input.bytes)).catch(() => null);
		if (entries && fb2EntryOf(entries)) {
			return fb2FormatParser.parse(input, onProgress, options);
		}
		if (!isComicName) throw new Error("ZIP_NOT_COMIC");
		return cbzParser.parse(input, onProgress, options);
	},
};
