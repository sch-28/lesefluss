import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import {
	assertDocumentWithinLimit,
	ImportDeadline,
	ImportLimitError,
} from "../utils/import-limits";
import { assertFile } from "../utils/raw-input";
import { canParsePdf } from "./matchers";
import {
	extractPageText,
	openImportPdf,
	originalOf,
	pageBookPayload,
	pageLead,
	readOutline,
	readPdfInfo,
	renderCover,
	scanPageBook,
} from "./pdf";

/**
 * The book-format PDF importer: each page's paragraphs as text, and the
 * outline as chapters at the pages it points at, never as lines of text.
 * A PDF without text comes back as a page book, as from the legacy one.
 */
export const pdfFormatParser: Parser = {
	id: "pdf-format",
	canParse: canParsePdf,
	async parse(input, onProgress, options): Promise<BookPayload> {
		assertFile(input);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const pdf = await openImportPdf(input, options);
		try {
			const { title, author } = await readPdfInfo(pdf.doc, input.fileName);
			if (options?.pageBookOnly) return await scanPageBook(input, pdf, { title, author });
			const parsed = blankDocument(options?.domParser?.() ?? new DOMParser());
			const { doc } = parsed;
			let extracted = 0;
			const pageLeads: string[] = [];
			const { numPages } = pdf.doc;
			for (let i = 1; i <= numPages; i++) {
				deadline.check();
				const page = await pdf.page(i);
				const text = await extractPageText(page);
				page.cleanup();
				pageLeads.push(pageLead(text));
				extracted += text.length;
				assertDocumentWithinLimit(extracted);
				const section = doc.body.appendChild(doc.createElement("div"));
				section.id = pageId(i - 1);
				for (const paragraph of text.split("\n\n")) {
					if (paragraph) section.appendChild(doc.createElement("p")).textContent = paragraph;
				}
				onProgress?.(Math.round((i / numPages) * 95));
			}
			if (!doc.body.textContent?.trim()) {
				onProgress?.(100);
				return await pageBookPayload(input, pdf.doc, { title, author });
			}
			const [outline, coverImage] = await Promise.all([
				readOutline(pdf.doc, () => deadline.check()).catch((err) => {
					if (err instanceof ImportLimitError) throw err;
					return [];
				}),
				renderCover(pdf.doc),
			]);
			const toc = outline
				.filter((entry) => entry.pageIndex < numPages)
				.map((entry) => ({ title: entry.title, level: entry.level, id: pageId(entry.pageIndex) }));
			const converted = await convertDocument(parsed, { toc, deadline });
			onProgress?.(100);
			return {
				...documentPayload(converted, {
					title,
					author,
					coverImage,
					fileFormat: "pdf",
					original: originalOf(input),
				}),
				pageLeads,
			};
		} finally {
			await pdf.close();
		}
	},
};

function pageId(pageIndex: number): string {
	return `lf-page-${pageIndex + 1}`;
}
