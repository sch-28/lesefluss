import { randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	renameSync,
	statSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PAGE_FILE_CAPS } from "@lesefluss/core";

/**
 * Large PDFs for the page-view performance spec, written at test time and kept
 * in a cache outside the repo. A change to what the writer produces must bump
 * GENERATOR_VERSION, or a stale file from the old writer is measured instead.
 */
const GENERATOR_VERSION = 1;

export type LargePdf = { title: string; path: string; pages: number; bytes: number };

export function largePdfCacheDir(): string {
	return (
		process.env.LESEFLUSS_PDF_FIXTURES ??
		join(homedir(), ".cache", "lesefluss-e2e", `large-pdfs-v${GENERATOR_VERSION}`)
	);
}

/** 300 pages, each one full-page image of its own (no shared object pdf.js could cache) and a caption. */
export function imageHeavyPdf(): LargePdf {
	const pages = 300;
	return cached("image-heavy.pdf", "Image Heavy Pages", pages, (w, title) => {
		const variants = Array.from({ length: 6 }, () =>
			deflateSync(randomBytes(IMAGE_W * IMAGE_H * 3), { level: 1 }),
		);
		writePdf(w, title, pages, (add, page) => {
			const image = add(
				`<< /Type /XObject /Subtype /Image /Width ${IMAGE_W} /Height ${IMAGE_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${variants[page % variants.length].length} >>`,
				variants[page % variants.length],
			);
			const ops = `q 612 0 0 792 0 0 cm /Im1 Do Q\nBT /F1 12 Tf 72 30 Td (Figure ${page + 1}) Tj ET`;
			return { ops, resources: `/XObject << /Im1 ${image} 0 R >>` };
		});
	});
}

/**
 * Text pages spread over a file just under the PDF cap: an unreferenced padding
 * stream after each page, so every page lives in its own far-off byte range.
 */
export function textPdfAtCap(): LargePdf {
	const pages = 1000;
	const target = PAGE_FILE_CAPS.pdf - 1024 * 1024;
	const padding = Math.floor(target / pages) - 4096;
	return cached("text-at-cap.pdf", "Text At The Cap", pages, (w, title) => {
		const filler = Buffer.alloc(padding, 0x20);
		writePdf(w, title, pages, (add, page) => {
			const lines = Array.from(
				{ length: 30 },
				(_, l) =>
					`(Page ${page + 1} line ${l + 1} of a long text that fills the page.) Tj 0 -20 Td`,
			);
			add(`<< /Length ${filler.length} >>`, filler);
			return { ops: `BT /F1 11 Tf 72 740 Td\n${lines.join("\n")}\nET`, resources: "" };
		});
	});
}

const IMAGE_W = 500;
const IMAGE_H = 700;
const FANOUT = 16;

type Writer = { write(chunk: string | Buffer): void; offset(): number };
type Add = (dict: string, stream?: Buffer) => number;

function cached(
	name: string,
	title: string,
	pages: number,
	write: (w: Writer, title: string) => void,
): LargePdf {
	const dir = largePdfCacheDir();
	const path = join(dir, name);
	if (!existsSync(path)) {
		mkdirSync(dir, { recursive: true });
		const part = `${path}.part`;
		const fd = openSync(part, "w");
		let written = 0;
		try {
			write(
				{
					write(chunk) {
						const bytes = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
						writeSync(fd, bytes);
						written += bytes.length;
					},
					offset: () => written,
				},
				title,
			);
		} finally {
			closeSync(fd);
		}
		renameSync(part, path);
	}
	const bytes = statSync(path).size;
	if (bytes > PAGE_FILE_CAPS.pdf) throw new Error(`${name} is over the PDF cap: ${bytes}`);
	return { title, path, pages, bytes };
}

/**
 * Streams the objects out as they are made, so a file near the cap never sits
 * in memory. Object numbers 1-4 are the catalog, the root page node, the font and the info.
 */
function writePdf(
	w: Writer,
	title: string,
	pageCount: number,
	page: (add: Add, index: number) => { ops: string; resources: string },
): void {
	const offsets: number[] = [];
	let next = 5;
	const writeObject = (num: number, dict: string, stream?: Buffer) => {
		offsets[num] = w.offset();
		w.write(`${num} 0 obj\n${dict}\n`);
		if (stream) {
			w.write("stream\n");
			w.write(stream);
			w.write("\nendstream\n");
		}
		w.write("endobj\n");
	};
	const add: Add = (dict, stream) => {
		const num = next++;
		writeObject(num, dict, stream);
		return num;
	};

	w.write("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
	writeObject(
		3,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
	);
	writeObject(4, `<< /Title (${title}) >>`);

	// Leaves first, then each level of the tree; a parent is numbered before its kids are written.
	const leafCount = Math.ceil(pageCount / FANOUT);
	const levels: number[][] = [];
	let width = leafCount;
	while (width > 1) {
		levels.unshift(Array.from({ length: width }, () => next++));
		width = Math.ceil(width / FANOUT);
	}
	const parentOfNode = (level: number, i: number) =>
		level === 0 ? 2 : levels[level - 1][Math.floor(i / FANOUT)];
	const leaves = levels.at(-1) ?? [2];

	const kidsOfLeaf: number[][] = leaves.map(() => []);
	for (let index = 0; index < pageCount; index++) {
		const { ops, resources } = page(add, index);
		const contents = add(
			`<< /Length ${Buffer.byteLength(ops, "latin1")} >>`,
			Buffer.from(ops, "latin1"),
		);
		const leaf = Math.floor(index / FANOUT);
		kidsOfLeaf[leaf].push(
			add(
				`<< /Type /Page /Parent ${leaves[leaf]} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> ${resources} >> /Contents ${contents} 0 R >>`,
			),
		);
	}

	const counts = new Map<number, number>();
	leaves.forEach((ref, i) => {
		if (ref !== 2) {
			counts.set(ref, kidsOfLeaf[i].length);
			const parent = parentOfNode(levels.length - 1, i);
			writeObject(ref, pagesNode(parent, kidsOfLeaf[i], kidsOfLeaf[i].length));
		}
	});
	for (let level = levels.length - 2; level >= 0; level--) {
		levels[level].forEach((ref, i) => {
			const kids = levels[level + 1].slice(i * FANOUT, (i + 1) * FANOUT);
			const count = kids.reduce((sum, kid) => sum + (counts.get(kid) ?? 0), 0);
			counts.set(ref, count);
			writeObject(ref, pagesNode(parentOfNode(level, i), kids, count));
		});
	}
	const rootKids = levels.length ? levels[0] : kidsOfLeaf[0];
	offsets[2] = w.offset();
	w.write(
		`2 0 obj\n<< /Type /Pages /Kids [${rootKids.map((k) => `${k} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`,
	);
	writeObject(1, "<< /Type /Catalog /Pages 2 0 R >>");

	const xref = w.offset();
	const size = next;
	w.write(`xref\n0 ${size}\n0000000000 65535 f \n`);
	for (let num = 1; num < size; num++) {
		w.write(
			`${String(offsets[num] ?? 0).padStart(10, "0")} 00000 ${offsets[num] === undefined ? "f" : "n"} \n`,
		);
	}
	w.write(`trailer\n<< /Size ${size} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

function pagesNode(parent: number, kids: number[], count: number): string {
	return `<< /Type /Pages /Parent ${parent} 0 R /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${count} >>`;
}
