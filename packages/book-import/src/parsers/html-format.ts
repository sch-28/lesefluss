import { convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import { titleFromFileName } from "../utils/file-format";
import { assertDocumentWithinLimit, ImportDeadline } from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { canParseHtml } from "./matchers";

/**
 * The book-format importer for a local HTML file: the whole body, styled by
 * its own `<style>` rules, with headings as chapters. An article fetched by
 * URL stays with the legacy importer, which keeps only what Readability finds.
 */
export const htmlFormatParser: Parser = {
	id: "html-format",
	canParse: canParseHtml,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		assertDocumentWithinLimit(input.bytes.byteLength);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const parser = options?.domParser?.() ?? new DOMParser();
		const doc = parser.parseFromString(new TextDecoder("utf-8").decode(input.bytes), "text/html");
		const title =
			oneLine(doc.title) ||
			oneLine(doc.getElementsByTagName("h1")[0]?.textContent) ||
			titleFromFileName(input.fileName);
		const author =
			oneLine(doc.querySelector('meta[name="author" i]')?.getAttribute("content")) || null;
		const language = oneLine(doc.documentElement?.getAttribute("lang")) || null;
		const converted = await convertDocument({ doc, mime: "text/html" }, { deadline });
		return documentPayload(converted, { title, author, language, fileFormat: "html" });
	},
};

function oneLine(value: string | null | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}
