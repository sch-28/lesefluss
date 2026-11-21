import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import {
	assertDocumentWithinLimit,
	ImportDeadline,
	ImportLimitError,
} from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { canParsePdf } from "./matchers";
import { extractPageText, openPdfDocument, readOutline, readPdfInfo, renderCover } from "./pdf";

/**
 * The book-format PDF importer: each page's paragraphs as text, and the
 * outline as chapters at the pages it points at, never as lines of text.
 * Throws `PDF_ENCRYPTED` and `PDF_NO_TEXT` as the legacy one does.
 */
export const pdfFormatParser: Parser = {
	id: "pdf-format",
	canParse: canParsePdf,
	async parse(input, onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const pdf = await openPdfDocument(input.bytes, options?.loadPdfjs);
		try {
			const { title, author } = await readPdfInfo(pdf, input.fileName);
			const parsed = blankDocument(options?.domParser?.() ?? new DOMParser());
			const { doc } = parsed;
			let extracted = 0;
			for (let i = 1; i <= pdf.numPages; i++) {
				deadline.check();
				const page = await pdf.getPage(i);
				const text = await extractPageText(page);
				page.cleanup();
				extracted += text.length;
				assertDocumentWithinLimit(extracted);
				const section = doc.body.appendChild(doc.createElement("div"));
				section.id = pageId(i - 1);
				for (const paragraph of text.split("\n\n")) {
					if (paragraph) section.appendChild(doc.createElement("p")).textContent = paragraph;
				}
				onProgress?.(Math.round((i / pdf.numPages) * 95));
			}
			if (!doc.body.textContent?.trim()) throw new Error("PDF_NO_TEXT");
			const [outline, coverImage] = await Promise.all([
				readOutline(pdf, () => deadline.check()).catch((err) => {
					if (err instanceof ImportLimitError) throw err;
					return [];
				}),
				renderCover(pdf),
			]);
			const toc = outline
				.filter((entry) => entry.pageIndex < pdf.numPages)
				.map((entry) => ({ title: entry.title, level: entry.level, id: pageId(entry.pageIndex) }));
			const converted = await convertDocument(parsed, { toc, deadline });
			onProgress?.(100);
			return documentPayload(converted, {
				title,
				author,
				coverImage,
				fileFormat: "pdf",
				original: { bytes: input.bytes, extension: "pdf" },
			});
		} finally {
			await pdf.destroy().catch(() => undefined);
		}
	},
};

function pageId(pageIndex: number): string {
	return `lf-page-${pageIndex + 1}`;
}
