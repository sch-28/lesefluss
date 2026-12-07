import { Readability } from "@mozilla/readability";
import { convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import { assertDocumentWithinLimit, ImportDeadline } from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { deriveTitle } from "../utils/title-heuristic";
import { ensureFullDocument } from "./html";
import { canParseHtml } from "./matchers";

/**
 * The book-format importer for a saved web article: what Readability finds,
 * converted with the declared cascade, so the app's URL import and the
 * extension's server import make the same book of the same page. Without an
 * article, or with an empty one, the whole body is converted.
 */
export const articleFormatParser: Parser = {
	id: "article-format",
	canParse: canParseHtml,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		assertDocumentWithinLimit(input.bytes.byteLength);
		const deadline = new ImportDeadline(options?.bookFormat?.now, options?.bookFormat?.limitMs);
		const parser = options?.domParser?.() ?? new DOMParser();
		const parse = (html: string) => parser.parseFromString(ensureFullDocument(html), "text/html");
		const doc = parse(new TextDecoder("utf-8").decode(input.bytes));
		const language = oneLine(doc.documentElement?.getAttribute("lang")) || null;

		let article: ReturnType<Readability["parse"]> = null;
		try {
			const clone = doc.cloneNode(true) as Document;
			stashHrefs(clone);
			article = new Readability(clone).parse();
		} catch {
			article = null;
		}
		deadline.check();

		let converted = article?.content
			? await convertDocument(
					{ doc: withoutStyleSheets(restoreHrefs(parse(article.content))), mime: "text/html" },
					{ deadline },
				)
			: null;
		if (!converted?.text) {
			converted = await convertDocument(
				{ doc: withoutStyleSheets(doc), mime: "text/html" },
				{ deadline },
			);
		}
		const title = oneLine(article?.title) || oneLine(doc.title) || deriveTitle(converted.text);
		const author = (article && oneLine(article.byline)) || null;
		return documentPayload(converted, { title, author, language, fileFormat: "html" });
	},
};

const HREF_STASH = "data-lesefluss-href";

/**
 * Readability resolves every relative link against the parsing document's
 * base, the app's own origin in the app and none on the server, so the hrefs
 * sit out its run as the page wrote them.
 */
function stashHrefs(doc: Document): void {
	for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
		a.setAttribute(HREF_STASH, a.getAttribute("href") ?? "");
		a.removeAttribute("href");
	}
}

function restoreHrefs(doc: Document): Document {
	for (const a of Array.from(doc.querySelectorAll(`a[${HREF_STASH}]`))) {
		a.setAttribute("href", a.getAttribute(HREF_STASH) ?? "");
		a.removeAttribute(HREF_STASH);
	}
	return doc;
}

/**
 * An article is styled by its own markup only. Under linkedom one `~` chain
 * selector can backtrack inside a single match the deadline cannot interrupt,
 * and a `<style>` Readability removed can come back when linkedom's
 * serialization of a CDATA section or a body `<title>` is parsed again.
 */
function withoutStyleSheets(doc: Document): Document {
	for (const style of Array.from(doc.querySelectorAll("style"))) style.remove();
	return doc;
}

function oneLine(value: string | null | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}
