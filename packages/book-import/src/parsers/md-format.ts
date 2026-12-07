import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import { titleFromFileName } from "../utils/file-format";
import {
	assertDocumentWithinLimit,
	ImportDeadline,
	ImportLimitError,
} from "../utils/import-limits";
import { appendMarkdown } from "../utils/markdown";
import { assertBytes } from "../utils/raw-input";
import { canParseMarkdown } from "./matchers";

/** The book-format Markdown importer: headings, emphasis, lists and code as markup, headings as chapters. */
export const mdFormatParser: Parser = {
	id: "md-format",
	canParse: canParseMarkdown,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		assertDocumentWithinLimit(input.bytes.byteLength);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const parsed = blankDocument(options?.domParser?.() ?? new DOMParser());
		try {
			appendMarkdown(new TextDecoder("utf-8").decode(input.bytes), parsed.doc.body);
		} catch (err) {
			// A line of millions of rule characters overflows the regex backtracking stack.
			if (err instanceof RangeError) throw new ImportLimitError("IMPORT_TOO_LARGE");
			throw err;
		}
		const converted = await convertDocument(parsed, { deadline });
		return documentPayload(converted, {
			title: titleFromFileName(input.fileName),
			author: null,
			fileFormat: "md",
		});
	},
};
