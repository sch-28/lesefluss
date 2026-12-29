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
import { crc32, deflateSync } from "node:zlib";

/**
 * Comic fixtures for the page-view performance spec, written at test time into
 * a cache outside the repo. A change to what the writers produce must bump
 * GENERATOR_VERSION, or a stale file from the old writer is measured instead.
 */
const GENERATOR_VERSION = 2;

/** A comic without ComicInfo.xml is titled by its file name, so a comic's title is its name's stem. */
export type PageBookFixture = { title: string; path: string; pages: number; bytes: number };

export function pageBookCacheDir(): string {
	return (
		process.env.LESEFLUSS_PAGE_BOOK_FIXTURES ??
		join(homedir(), ".cache", "lesefluss-e2e", `page-books-v${GENERATOR_VERSION}`)
	);
}

/** 200 pages of a scan's size, each with noise of its own so no two pages decode the same. */
export function largeComic(): PageBookFixture {
	const pages = 200;
	return cached("large-comic.cbz", "large-comic", pages, (zip) => {
		for (let page = 0; page < pages; page++)
			zip.add(`pages/${String(page + 1).padStart(3, "0")}.png`, png(1600, 2400, page));
	});
}

/** Six small pages, for flows on a page book rather than its speed. */
export function smallComic(): PageBookFixture {
	const pages = 6;
	return cached("small-comic.cbz", "small-comic", pages, (zip) => {
		for (let page = 0; page < pages; page++)
			zip.add(`pages/${String(page + 1).padStart(3, "0")}.png`, png(600, 900, page));
	});
}

/** The small comic as its reader finds it later in the storage: the first four pages. */
export function shortComic(): PageBookFixture {
	const pages = 4;
	return cached("short-comic.cbz", "short-comic", pages, (zip) => {
		for (let page = 0; page < pages; page++)
			zip.add(`pages/${String(page + 1).padStart(3, "0")}.png`, png(600, 900, page));
	});
}

/** Sixty tall comic pages after a wide cover, for a strip streamed from storage. */
export function streamComic(): PageBookFixture {
	const pages = 60;
	return cached("stream-comic.cbz", "stream-comic", pages, (zip) => {
		zip.add("pages/001.png", png(1200, 600, 0));
		for (let page = 1; page < pages; page++)
			zip.add(`pages/${String(page + 1).padStart(3, "0")}.png`, png(600, 1500, page));
	});
}

/** A webtoon: 80 strips of 800 x 3200 that read as one, for the Scroll layout. */
export function webtoon(): PageBookFixture {
	const pages = 80;
	return cached("webtoon.cbz", "webtoon", pages, (zip) => {
		for (let page = 0; page < pages; page++)
			zip.add(`strip/${String(page + 1).padStart(3, "0")}.png`, png(800, 3200, page));
	});
}

/**
 * A fixed-layout picture book of text pages laid out at 600 x 800, each with one
 * of the book's pictures and a paragraph, so every page is a live frame.
 */
export function fixedLayoutPictureBook(): PageBookFixture {
	const pages = 60;
	return cached("picture-book.epub", "Fixed Layout Picture Book", pages, (zip, title) => {
		zip.add("mimetype", Buffer.from("application/epub+zip"));
		zip.add(
			"META-INF/container.xml",
			Buffer.from(
				'<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
			),
		);
		const pictures = 4;
		for (let p = 0; p < pictures; p++) zip.add(`OEBPS/images/p${p}.png`, png(1000, 700, p));
		zip.add(
			"OEBPS/page.css",
			Buffer.from(
				"body{margin:0;width:600px;height:800px;font-family:serif}img{width:560px;margin:20px}p{margin:0 32px;font-size:22px;line-height:1.4}",
			),
		);
		const manifest = [
			'<item id="css" href="page.css" media-type="text/css"/>',
			...Array.from(
				{ length: pictures },
				(_, p) => `<item id="img${p}" href="images/p${p}.png" media-type="image/png"/>`,
			),
		];
		const spine: string[] = [];
		for (let page = 0; page < pages; page++) {
			const name = `page${page + 1}.xhtml`;
			zip.add(
				`OEBPS/${name}`,
				Buffer.from(
					`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Page ${page + 1}</title><meta name="viewport" content="width=600, height=800"/><link rel="stylesheet" href="page.css"/></head><body><img src="images/p${page % pictures}.png" alt=""/><p>Page ${page + 1}. The fox walked on through the wood, past the river and the old mill, until the light was gone.</p></body></html>`,
				),
			);
			manifest.push(`<item id="p${page + 1}" href="${name}" media-type="application/xhtml+xml"/>`);
			spine.push(`<itemref idref="p${page + 1}"/>`);
		}
		zip.add(
			"OEBPS/content.opf",
			Buffer.from(
				`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">picture-book-perf</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language><meta property="rendition:layout">pre-paginated</meta><meta property="dcterms:modified">2026-11-27T00:00:00Z</meta></metadata><manifest>${manifest.join("")}</manifest><spine>${spine.join("")}</spine></package>`,
			),
		);
	});
}

type Zip = { add(name: string, data: Buffer): void };

function cached(
	name: string,
	title: string,
	pages: number,
	write: (zip: Zip, title: string) => void,
): PageBookFixture {
	const dir = pageBookCacheDir();
	const path = join(dir, name);
	if (!existsSync(path)) {
		mkdirSync(dir, { recursive: true });
		const part = `${path}.part`;
		const fd = openSync(part, "w");
		try {
			writeStoredZip(fd, (zip) => write(zip, title));
		} finally {
			closeSync(fd);
		}
		renameSync(part, path);
	}
	return { title, path, pages, bytes: statSync(path).size };
}

/** A stored (uncompressed) zip, each entry written as it is made; no Zip64, so under 4 GiB. */
function writeStoredZip(fd: number, fill: (zip: Zip) => void): void {
	let offset = 0;
	const out = (bytes: Buffer) => {
		writeSync(fd, bytes);
		offset += bytes.length;
	};
	const central: Buffer[] = [];
	let count = 0;
	fill({
		add(name, data) {
			const nameBytes = Buffer.from(name, "utf8");
			const crc = crc32(data);
			const local = Buffer.alloc(30);
			local.writeUInt32LE(0x04034b50, 0);
			local.writeUInt16LE(20, 4);
			local.writeUInt32LE(crc, 14);
			local.writeUInt32LE(data.length, 18);
			local.writeUInt32LE(data.length, 22);
			local.writeUInt16LE(nameBytes.length, 26);
			const header = Buffer.alloc(46);
			header.writeUInt32LE(0x02014b50, 0);
			header.writeUInt16LE(20, 4);
			header.writeUInt16LE(20, 6);
			header.writeUInt32LE(crc, 16);
			header.writeUInt32LE(data.length, 20);
			header.writeUInt32LE(data.length, 24);
			header.writeUInt16LE(nameBytes.length, 28);
			header.writeUInt32LE(offset, 42);
			central.push(header, nameBytes);
			count++;
			out(local);
			out(nameBytes);
			out(data);
		},
	});
	const directoryAt = offset;
	for (const part of central) out(part);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(count, 8);
	end.writeUInt16LE(count, 10);
	end.writeUInt32LE(offset - directoryAt, 12);
	end.writeUInt32LE(directoryAt, 16);
	out(end);
}

/**
 * An RGB PNG: a gradient tinted by `seed`, with a band of noise every 64 rows,
 * so the file stays small while each page still inflates and decodes on its own.
 */
function png(width: number, height: number, seed: number): Buffer {
	const stride = width * 3 + 1;
	const raw = Buffer.alloc(stride * height);
	const tint = (seed * 37) % 256;
	for (let y = 0; y < height; y++) {
		const row = y * stride;
		if (y % 64 < 4) {
			randomBytes(width * 3).copy(raw, row + 1);
			continue;
		}
		const shade = Math.floor((y / height) * 255);
		for (let x = 0; x < width; x++) {
			const at = row + 1 + x * 3;
			raw[at] = shade;
			raw[at + 1] = (x + tint) & 0xff;
			raw[at + 2] = tint;
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw, { level: 1 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function chunk(type: string, data: Buffer): Buffer {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(data.length, 0);
	head.write(type, 4, "latin1");
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
	return Buffer.concat([head, data, crc]);
}
