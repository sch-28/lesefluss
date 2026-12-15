/**
 * Small, real PDF files for tests that run the actual pdf.js, built by hand so
 * no binary fixture is checked in. Each page is a list of paragraphs, each
 * paragraph a list of lines.
 */

/** Text drawn from `x` on its line, in points from the page's left edge, as a column or a table cell. */
export type PdfFixtureRun = { x: number; text: string };

/** A line is its text from the left margin, or runs placed apart on one baseline, written after the page's other text. */
export type PdfFixturePage = (string | PdfFixtureRun[])[][];

export type PdfFixture = {
	title?: string;
	author?: string;
	pages: PdfFixturePage[];
	/** Japanese text in a non-embedded Adobe-Japan1 font: pdf.js needs its CMaps to read it. */
	font?: "helvetica" | "cjk";
	/**
	 * Kids per node of a balanced page tree, as large files are written; without
	 * it every page hangs off the root, and pdf.js then fetches every page at the first.
	 */
	fanout?: number;
};

const LINE_STEP = 14;
const PARENT = "__PARENT__";
const PARAGRAPH_STEP = 30;

export function buildPdf(fixture: PdfFixture): ArrayBuffer {
	const objects: string[] = [];
	const add = (body: string): number => {
		objects.push(body);
		return objects.length;
	};

	const catalog = add("");
	const pages = add("");
	const font = fixture.font === "cjk" ? addCjkFont(add) : addHelvetica(add);
	const info = add(
		`<< ${fixture.title ? `/Title ${literal(fixture.title)} ` : ""}${fixture.author ? `/Author ${literal(fixture.author)} ` : ""}>>`,
	);

	const kids: number[] = [];
	for (const page of fixture.pages) {
		const ops = contentOps(page, fixture.font === "cjk" ? utf16Hex : literal);
		const contents = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
		kids.push(
			add(
				`<< /Type /Page /Parent ${PARENT} /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R >>`,
			),
		);
	}
	objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
	let level = kids.map((ref) => ({ ref, count: 1 }));
	const setParent = (ref: number, parent: number) => {
		objects[ref - 1] = objects[ref - 1].replace(PARENT, `${parent} 0 R`);
	};
	const fanout = fixture.fanout ?? Number.POSITIVE_INFINITY;
	while (level.length > fanout) {
		const next: typeof level = [];
		for (let i = 0; i < level.length; i += fanout) {
			const group = level.slice(i, i + fanout);
			const count = group.reduce((sum, node) => sum + node.count, 0);
			const ref = add(
				`<< /Type /Pages /Parent ${PARENT} /Kids [${group.map((n) => `${n.ref} 0 R`).join(" ")}] /Count ${count} >>`,
			);
			for (const node of group) setParent(node.ref, ref);
			next.push({ ref, count });
		}
		level = next;
	}
	for (const node of level) setParent(node.ref, pages);
	objects[pages - 1] =
		`<< /Type /Pages /Kids [${level.map((n) => `${n.ref} 0 R`).join(" ")}] /Count ${kids.length} >>`;

	let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
	const offsets: number[] = [];
	objects.forEach((body, i) => {
		offsets.push(out.length);
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

	const bytes = new Uint8Array(out.length);
	for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
	return bytes.buffer;
}

function addHelvetica(add: (body: string) => number): number {
	return add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
}

function addCjkFont(add: (body: string) => number): number {
	const descriptor = add(
		"<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
	);
	const cidFont = add(
		`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor ${descriptor} 0 R /DW 1000 >>`,
	);
	return add(
		`<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [${cidFont} 0 R] >>`,
	);
}

function contentOps(page: PdfFixturePage, encode: (text: string) => string): string {
	const ops = ["BT", "/F1 12 Tf", "72 720 Td"];
	let y = 720;
	const placed: (PdfFixtureRun & { y: number })[] = [];
	page.forEach((paragraph, p) => {
		paragraph.forEach((line, l) => {
			if (p > 0 || l > 0) {
				const step = l === 0 ? PARAGRAPH_STEP : LINE_STEP;
				y -= step;
				ops.push(`0 ${-step} Td`);
			}
			if (typeof line === "string") {
				ops.push(`${encode(line)} Tj`);
				return;
			}
			for (const run of line) placed.push({ ...run, y });
		});
	});
	// Column by column, as layout tools write a page: a run then follows the one above it in the
	// stream, not the one left of it, so pdf.js puts no space between runs on one line.
	placed.sort((a, b) => a.x - b.x || b.y - a.y);
	for (const run of placed) ops.push(`1 0 0 1 ${run.x} ${run.y} Tm`, `${encode(run.text)} Tj`);
	ops.push("ET");
	return ops.join("\n");
}

/** A WinAnsi string literal; the fixtures only use Latin-1 text. */
function literal(text: string): string {
	return `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;
}

function utf16Hex(text: string): string {
	let hex = "";
	for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
	return `<${hex}>`;
}
