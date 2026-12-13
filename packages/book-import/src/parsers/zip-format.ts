import { bytesSource } from "../comic/archive";
import type { Parser } from "../types";
import { isZippedFb2Name } from "../utils/file-format";
import { assertBytes } from "../utils/raw-input";
import { readZipDirectory } from "../utils/zip";
import { cbzParser } from "./cbz";
import { fb2EntryOf, fb2FormatParser } from "./fb2";
import { canParseZip } from "./matchers";

/**
 * A whole zip, told apart by what it holds: exactly one `*.fb2` entry imports
 * as that FB2. Otherwise a `.cbz` is a comic, a `.fb2.zip` whose directory
 * can't be read is `IMPORT_DAMAGED`, and any other `.zip` is `ZIP_NOT_COMIC`.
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
		if (!entries && isZippedFb2Name(input.fileName)) throw new Error("IMPORT_DAMAGED");
		if (!isComicName) throw new Error("ZIP_NOT_COMIC");
		return cbzParser.parse(input, onProgress, options);
	},
};
