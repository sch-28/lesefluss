import type { ImportPipelineOptions, Parser, RawInput } from "../types";
import {
	canParseCbz,
	canParseDocx,
	canParseEpub,
	canParseFb2,
	canParseHtml,
	canParseKfx,
	canParseMarkdown,
	canParseMobi,
	canParsePdf,
	canParseText,
	canParseTxt,
	canParseZip,
} from "./matchers";

const CBZ_LOADER = {
	canParse: canParseCbz,
	load: async () => (await import("./cbz")).cbzParser,
};

/**
 * Parsers tried in order; first `canParse` match wins. Specific matchers
 * (EPUB, HTML, PDF, MD) come before broader fallbacks (TXT, text).
 */
const PARSER_LOADERS: readonly {
	canParse(input: RawInput): boolean;
	load(): Promise<Parser>;
}[] = [
	{
		canParse: canParseEpub,
		load: async () => (await import("./epub")).epubParser,
	},
	{
		canParse: canParseHtml,
		load: async () => (await import("./html")).htmlParser,
	},
	{
		canParse: canParsePdf,
		load: async () => (await import("./pdf")).pdfParser,
	},
	CBZ_LOADER,
	{
		canParse: canParseMarkdown,
		load: async () => (await import("./md")).mdParser,
	},
	{
		canParse: canParseTxt,
		load: async () => (await import("./txt")).txtParser,
	},
	{
		canParse: canParseText,
		load: async () => (await import("./text")).textParser,
	},
];

/**
 * The book-format importers, which write markup and an import report. Pasted
 * text has none and stays with the legacy text parser.
 */
const BOOK_FORMAT_LOADERS: typeof PARSER_LOADERS = [
	{
		canParse: canParseEpub,
		load: async () => (await import("./epub-format")).epubFormatParser,
	},
	{
		canParse: canParseHtml,
		load: async () => (await import("./html-format")).htmlFormatParser,
	},
	{
		canParse: canParsePdf,
		load: async () => (await import("./pdf-format")).pdfFormatParser,
	},
	{
		canParse: canParseFb2,
		load: async () => (await import("./fb2")).fb2FormatParser,
	},
	{
		canParse: canParseDocx,
		load: async () => (await import("./docx")).docxFormatParser,
	},
	{
		canParse: canParseMobi,
		load: async () => (await import("./mobi/parser")).mobiFormatParser,
	},
	{
		canParse: canParseKfx,
		load: async () => (await import("./mobi/parser")).kfxFormatParser,
	},
	{
		canParse: canParseZip,
		load: async () => (await import("./zip-format")).zipFormatParser,
	},
	CBZ_LOADER,
	{
		canParse: canParseMarkdown,
		load: async () => (await import("./md-format")).mdFormatParser,
	},
	{
		canParse: canParseTxt,
		load: async () => (await import("./txt-format")).txtFormatParser,
	},
	{
		canParse: canParseText,
		load: async () => (await import("./text")).textParser,
	},
];

/** A web article: the page's article, not its whole body. */
const ARTICLE_FORMAT_LOADERS: typeof PARSER_LOADERS = [
	{
		canParse: canParseHtml,
		load: async () => (await import("./article-format")).articleFormatParser,
	},
];

export async function pickParser(
	input: RawInput,
	options?: ImportPipelineOptions,
): Promise<Parser> {
	const loaders = options?.bookFormat?.article
		? ARTICLE_FORMAT_LOADERS
		: options?.bookFormat
			? BOOK_FORMAT_LOADERS
			: PARSER_LOADERS;
	const loader = loaders.find((p) => p.canParse(input));
	if (!loader) {
		const desc = input.kind === "text" ? "text input" : input.fileName;
		throw new Error(`No parser available for ${desc}`);
	}
	const parser = await loader.load();
	if (!parser.canParse(input)) {
		const desc = input.kind === "text" ? "text input" : input.fileName;
		throw new Error(`No parser available for ${desc}`);
	}
	return parser;
}
