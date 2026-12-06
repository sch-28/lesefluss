import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import type { BookPayload, Parser } from "../types";
import { titleFromFileName } from "../utils/file-format";
import { assertDocumentWithinLimit, ImportDeadline } from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { canParseTxt } from "./matchers";

const NUMBER =
	"([0-9]+|(?=[mdclxvi])m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn)";
/** A line alone in its paragraph that names a part or a chapter, as plain-text books set them: a number, then at most a short title. */
const PART_LINE = new RegExp(
	`^(part|book|volume)\\s+${NUMBER}\\b([.:\\u2013\\u2014-][^\\n]{0,80})?$`,
	"i",
);
const CHAPTER_LINE = new RegExp(
	`^((chapter|kapitel)\\s+${NUMBER}\\b([.:\\u2013\\u2014-][^\\n]{0,80})?|prologue|epilogue|preface|foreword|afterword|introduction)$`,
	"i",
);

/** Hard-wrapped text wraps its lines below this; a longer line is a whole paragraph. */
const WRAPPED_LINE_MAX = 100;

/**
 * The book-format TXT importer: blank lines end a paragraph, every other line
 * break stays a line break inside it, and a line alone in its paragraph that
 * reads like "Chapter 3" or "Part II" becomes a heading and a chapter. A block
 * with a line too long to be hard-wrapped, or a file without any blank line,
 * puts one paragraph on each line.
 */
export const txtFormatParser: Parser = {
	id: "txt-format",
	canParse: canParseTxt,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		assertDocumentWithinLimit(input.bytes.byteLength);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const source = new TextDecoder("utf-8").decode(input.bytes).replace(/\r\n?/g, "\n");
		const parsed = blankDocument(options?.domParser?.() ?? new DOMParser());
		const { doc } = parsed;
		for (const lines of paragraphsOf(source)) {
			const heading =
				lines.length === 1
					? PART_LINE.test(lines[0])
						? "h1"
						: CHAPTER_LINE.test(lines[0])
							? "h2"
							: null
					: null;
			const el = doc.body.appendChild(doc.createElement(heading ?? "p"));
			lines.forEach((line, i) => {
				if (i > 0) el.appendChild(doc.createElement("br"));
				el.appendChild(doc.createTextNode(line));
			});
		}
		const converted = await convertDocument(parsed, { deadline });
		return documentPayload(converted, {
			title: titleFromFileName(input.fileName),
			author: null,
			fileFormat: "txt",
		});
	},
};

function* paragraphsOf(source: string): Generator<string[]> {
	const blocks = source
		.split(/\n[ \t]*\n/)
		.map((block) => block.split("\n").map((line) => line.trim()))
		.filter((lines) => lines.some(Boolean));
	for (const lines of blocks) {
		while (!lines[0]) lines.shift();
		while (!lines[lines.length - 1]) lines.pop();
		if (blocks.length === 1 || lines.some((line) => line.length > WRAPPED_LINE_MAX))
			for (const line of lines) {
				if (line) yield [line];
			}
		else yield lines;
	}
}
