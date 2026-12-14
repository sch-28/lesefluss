import {
	appendBezierCurve,
	beginText,
	clip,
	closePath,
	concatTransformationMatrix,
	EncryptedPDFError,
	endPath,
	endText,
	fill,
	LineCapStyle,
	LineJoinStyle,
	lineTo,
	moveTo,
	PDFDocument,
	type PDFFont,
	type PDFName,
	type PDFOperator,
	type PDFPage,
	PDFStream,
	popGraphicsState,
	pushGraphicsState,
	rectangle,
	setFillingRgbColor,
	setFontAndSize,
	setGraphicsState,
	setLineCap,
	setLineJoin,
	setLineWidth,
	setStrokingRgbColor,
	setTextMatrix,
	showText,
	stroke,
} from "@cantoo/pdf-lib";
import { isDecodable, jpegOrientation, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import fontkit from "@pdf-lib/fontkit";
import {
	MARK_UNITS,
	type MarkShape,
	NOTE_FONT_OF_PAGE,
	NOTE_INK,
} from "@/services/page-marks/mark-model";
import { type FontIO, fontsFor, type NoteFont } from "./fonts";
import {
	type DisplaySpace,
	displaySpaceOf,
	markRgb,
	normalizedRotation,
	notePaperRgb,
	type PathCommand,
	type Rgb,
	rgbOf,
	strokedMark,
} from "./geometry";
import { type FontMetrics, layoutNote } from "./note-layout";

export type MarkOnPage = { page: number; shape: MarkShape };

export class ExportRefusedError extends Error {
	constructor(readonly reason: "encrypted") {
		super(`EXPORT_${reason.toUpperCase()}`);
	}
}

/** A comic's page images, in reading order. */
export type ComicPages = { count: number; read(index: number): Promise<Uint8Array> };

/** A page image as a JPEG the PDF can hold: turned by its EXIF orientation, on white. */
export type ToJpeg = (bytes: Uint8Array, type: string) => Promise<Uint8Array>;

// PDF readers refuse a page side over 14400 points.
const MAX_PAGE_SIDE = 14400;
const MARKER_OPACITY = 0.4;
const NOTE_LINE_HEIGHT = 1.3;
const NOTE_PAD_X = 0.45;
const NOTE_PAD_Y = 0.25;
const NOTE_BORDER = 0.2;

/** `original` with each mark drawn into its page; the original's bytes are left as they are. */
export async function pdfWithMarks(
	original: Uint8Array,
	marks: readonly MarkOnPage[],
	fontIO?: FontIO,
): Promise<Uint8Array> {
	let doc: PDFDocument;
	try {
		doc = await PDFDocument.load(original.slice(), { updateMetadata: false });
	} catch (err) {
		if (err instanceof EncryptedPDFError) throw new ExportRefusedError("encrypted");
		throw err;
	}
	const writer = await marksWriter(doc, marks, fontIO);
	const pages = doc.getPages();
	for (const [index, onPage] of byPage(marks)) {
		const page = pages[index];
		if (page) await writer.draw(page, displaySpaceOf(visibleBox(page)), onPage);
	}
	return doc.save();
}

/** A comic as a PDF of its pages, each the size of its picture, with the marks drawn over them. */
export async function comicWithMarks(
	pages: ComicPages,
	marks: readonly MarkOnPage[],
	toJpeg: ToJpeg,
	fontIO?: FontIO,
	maxImageBytes = Number.POSITIVE_INFINITY,
): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	let imageBytes = 0;
	const writer = await marksWriter(doc, marks, fontIO);
	const onPages = byPage(marks);
	let lastSize = { width: 1000, height: 1500 };
	for (let index = 0; index < pages.count; index++) {
		const bytes = await pages.read(index).catch(() => null);
		const image = bytes ? pageImageOf(bytes) : null;
		if (image && !isDecodable(image.size)) throw new Error("COMIC_PAGE_TOO_LARGE");
		const size = image ? fitted(image.size) : lastSize;
		lastSize = size;
		const page = doc.addPage([size.width, size.height]);
		const embedded =
			bytes && image ? await embedImage(doc, bytes, image.type, toJpeg).catch(() => null) : null;
		if (embedded) {
			page.drawImage(embedded, { x: 0, y: 0, ...size });
			// A PNG stays decoded to raw pixels until embedded; doing it per page keeps one page's pixels in memory, not the book's.
			await embedded.embed();
			// A small PNG can embed hundreds of times larger, so the cap counts what the PDF holds, before save copies it all.
			const stream = doc.context.lookup(embedded.ref);
			imageBytes += stream instanceof PDFStream ? stream.getContentsSize() : 0;
			if (imageBytes > maxImageBytes) throw new Error("COMIC_PAGE_TOO_LARGE");
		}
		const onPage = onPages.get(index);
		if (onPage) {
			const space = displaySpaceOf({ x0: 0, y0: 0, x1: size.width, y1: size.height, rotate: 0 });
			await writer.draw(page, space, onPage);
		}
	}
	return doc.save();
}

function fitted({ width, height }: { width: number; height: number }) {
	const scale = Math.min(1, MAX_PAGE_SIDE / Math.max(width, height));
	return { width: width * scale, height: height * scale };
}

async function embedImage(doc: PDFDocument, bytes: Uint8Array, type: string, toJpeg: ToJpeg) {
	if (type === "image/jpeg" && jpegOrientation(bytes) === 1) return doc.embedJpg(bytes);
	if (type === "image/png") {
		return doc.embedPng(bytes).catch(async () => doc.embedJpg(await toJpeg(bytes, type)));
	}
	return doc.embedJpg(await toJpeg(bytes, type));
}

function byPage(marks: readonly MarkOnPage[]): Map<number, MarkShape[]> {
	const pages = new Map<number, MarkShape[]>();
	for (const { page, shape } of marks) {
		const list = pages.get(page);
		if (list) list.push(shape);
		else pages.set(page, [shape]);
	}
	return pages;
}

/** The page as pdf.js shows it: its CropBox inside its MediaBox, turned by /Rotate. */
function visibleBox(page: PDFPage) {
	const media = page.getMediaBox();
	const crop = page.getCropBox();
	const x0 = Math.max(
		Math.min(media.x, media.x + media.width),
		Math.min(crop.x, crop.x + crop.width),
	);
	const y0 = Math.max(
		Math.min(media.y, media.y + media.height),
		Math.min(crop.y, crop.y + crop.height),
	);
	const x1 = Math.min(
		Math.max(media.x, media.x + media.width),
		Math.max(crop.x, crop.x + crop.width),
	);
	const y1 = Math.min(
		Math.max(media.y, media.y + media.height),
		Math.max(crop.y, crop.y + crop.height),
	);
	const isEmpty = x1 <= x0 || y1 <= y0;
	return {
		...(isEmpty
			? { x0: media.x, y0: media.y, x1: media.x + media.width, y1: media.y + media.height }
			: { x0, y0, x1, y1 }),
		rotate: normalizedRotation(page.getRotation().angle),
	};
}

/**
 * @cantoo/pdf-lib calls a subset's `encode()` when it has one, as newer fontkits take no
 * argument there; @pdf-lib/fontkit's `encode(stream)` needs one and throws. Handing pdf-lib
 * a subset without `encode` makes it take `encodeStream()`, which this fontkit has.
 */
const subsettingFontkit = {
	create(bytes: Uint8Array, name?: string) {
		const font = fontkit.create(bytes, name);
		const createSubset = font.createSubset.bind(font);
		Object.assign(font, {
			createSubset: () => {
				const subset = createSubset();
				return {
					includeGlyph: (glyph: Parameters<typeof subset.includeGlyph>[0]) =>
						subset.includeGlyph(glyph),
					get cff() {
						return (subset as unknown as { cff?: unknown }).cff;
					},
					encodeStream: () => subset.encodeStream(),
				};
			},
		});
		return font;
	},
};

async function marksWriter(doc: PDFDocument, marks: readonly MarkOnPage[], fontIO?: FontIO) {
	const texts = marks.flatMap(({ shape }) => (shape.kind === "text" ? [shape.text] : []));
	const fonts: NoteFont[] = texts.length > 0 ? await fontsFor(texts, fontIO) : [];
	doc.registerFontkit(
		subsettingFontkit as unknown as Parameters<PDFDocument["registerFontkit"]>[0],
	);
	const metrics: FontMetrics[] = fonts.map(({ face }) => ({
		hasGlyph: (code) => face.hasGlyphForCodePoint(code),
		widthOf: (text, size) => (face.layout(text).advanceWidth * size) / face.unitsPerEm,
	}));
	const embedded = new Map<number, Promise<PDFFont>>();
	const pdfFont = (index: number) => {
		let font = embedded.get(index);
		if (!font) {
			font = doc.embedFont(fonts[index].bytes, { subset: true });
			embedded.set(index, font);
		}
		return font;
	};
	const markerRef = doc.context.register(
		doc.context.obj({ Type: "ExtGState", CA: MARKER_OPACITY, ca: MARKER_OPACITY, BM: "Multiply" }),
	);
	const note = { fonts, metrics, pdfFont };

	return {
		async draw(page: PDFPage, space: DisplaySpace, shapes: readonly MarkShape[]) {
			// Wraps the page's own content in q/Q, so a matrix it leaves set cannot move the marks.
			page.node.normalize();
			const ops: PDFOperator[] = [pushGraphicsState(), concatTransformationMatrix(...space.matrix)];
			let markerState: PDFName | null = null;
			// The reader lays notes over every stroke, whatever was drawn first.
			const notesLast = [...shapes].sort(
				(a, b) => Number(a.kind === "text") - Number(b.kind === "text"),
			);
			for (const shape of notesLast) {
				if (shape.kind === "text") {
					ops.push(...(await noteOps(page, space, shape, note)));
					continue;
				}
				const stroked = strokedMark(shape, space.width, space.height);
				if (!stroked) continue;
				ops.push(pushGraphicsState());
				if (stroked.isMarker) {
					markerState ??= page.node.newExtGState("GS", markerRef);
					ops.push(setGraphicsState(markerState));
				}
				ops.push(
					strokeColor(stroked.color),
					setLineWidth(stroked.lineWidth),
					setLineCap(stroked.isMarker ? LineCapStyle.Butt : LineCapStyle.Round),
					setLineJoin(LineJoinStyle.Round),
					...pathOps(stroked.path),
					stroke(),
					popGraphicsState(),
				);
			}
			ops.push(popGraphicsState());
			page.pushOperators(...ops);
		},
	};
}

type NoteFonts = {
	fonts: readonly NoteFont[];
	metrics: readonly FontMetrics[];
	pdfFont: (index: number) => Promise<PDFFont>;
};

/** A note as the reader's note box shows it: tinted paper with a coloured edge, its words wrapped, cut at the page's foot. */
async function noteOps(
	page: PDFPage,
	space: DisplaySpace,
	shape: Extract<MarkShape, { kind: "text" }>,
	{ fonts, metrics, pdfFont }: NoteFonts,
): Promise<PDFOperator[]> {
	if (fonts.length === 0) return [];
	const { width: pageWidth, height: pageHeight } = space;
	const size = NOTE_FONT_OF_PAGE[shape.width] * pageWidth;
	const boxWidth = (shape.geom.w / MARK_UNITS) * pageWidth;
	const left = Math.min((shape.geom.x / MARK_UNITS) * pageWidth, pageWidth - boxWidth);
	const top = (shape.geom.y / MARK_UNITS) * pageHeight;
	const border = NOTE_BORDER * size;
	const padX = NOTE_PAD_X * size;
	const padY = NOTE_PAD_Y * size;
	const lineHeight = NOTE_LINE_HEIGHT * size;
	const lines = layoutNote(shape.text, metrics, size, Math.max(0, boxWidth - border - 2 * padX));
	const boxHeight = Math.min(lines.length * lineHeight + 2 * padY, pageHeight - top);
	const { face } = fonts[0];
	const ascent = face.ascent / face.unitsPerEm;
	const descent = -face.descent / face.unitsPerEm;
	const firstBaseline = top + padY + (lineHeight - (ascent + descent) * size) / 2 + ascent * size;

	const ops: PDFOperator[] = [
		pushGraphicsState(),
		rectangle(left, top, boxWidth, boxHeight),
		clip(),
		endPath(),
		fillColor(notePaperRgb(shape.color)),
		rectangle(left, top, boxWidth, boxHeight),
		fill(),
		fillColor(markRgb(shape.color)),
		rectangle(left, top, border, boxHeight),
		fill(),
		fillColor(rgbOf(NOTE_INK)),
		beginText(),
	];
	for (const [row, runs] of lines.entries()) {
		const baseline = firstBaseline + row * lineHeight;
		if (baseline - ascent * size > top + boxHeight) break;
		for (const run of runs) {
			const font = await pdfFont(run.font);
			const name = page.node.newFontDictionary(font.name, font.ref);
			ops.push(
				setFontAndSize(name, size),
				// The marks' space runs downwards; text is set upright in it by flipping y back.
				setTextMatrix(1, 0, 0, -1, left + border + padX + run.x, baseline),
				showText(font.encodeText(run.text)),
			);
		}
	}
	ops.push(endText(), popGraphicsState());
	return ops;
}

const strokeColor = ({ r, g, b }: Rgb) => setStrokingRgbColor(r, g, b);
const fillColor = ({ r, g, b }: Rgb) => setFillingRgbColor(r, g, b);

function pathOps(path: readonly PathCommand[]): PDFOperator[] {
	return path.map((command) => {
		switch (command.op) {
			case "M":
				return moveTo(command.x, command.y);
			case "L":
				return lineTo(command.x, command.y);
			case "C":
				return appendBezierCurve(
					command.x1,
					command.y1,
					command.x2,
					command.y2,
					command.x,
					command.y,
				);
			default:
				return closePath();
		}
	});
}
