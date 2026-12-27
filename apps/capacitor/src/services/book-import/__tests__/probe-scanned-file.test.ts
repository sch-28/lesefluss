import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScannedFile } from "../sources/folder-scan";

const library = vi.hoisted(() => ({
	copies: new Set<string>(),
	pageSources: new Set<string>(),
}));
vi.mock("../../db/queries/page-books", () => ({
	findBookCopy: async (sha: string) => (library.copies.has(sha) ? { id: "copy" } : null),
	findPageBookBySource: async (sha: string) =>
		library.pageSources.has(sha) ? { id: "page-book" } : null,
}));
// As pdf.js does: the probe takes the buffer over, leaving it empty for anyone after.
vi.mock("@lesefluss/book-import", async (importOriginal) => ({
	...(await importOriginal<object>()),
	probeBookMetadata: async (input: { bytes: ArrayBuffer; fileName: string }) => {
		structuredClone(input.bytes, { transfer: [input.bytes] });
		return { title: input.fileName };
	},
}));

const { probeScannedFile } = await import("../batch");
const { sha256OfBytes } = await import("../../originals");

function scanned(name: string, text: string): ScannedFile {
	const file = new File([text], name, { type: "application/pdf" });
	return {
		id: name,
		name,
		relativePath: name,
		size: file.size,
		format: "pdf",
		handle: { kind: "file", file },
	};
}
const shaOf = (text: string) => sha256OfBytes(new TextEncoder().encode(text).buffer as ArrayBuffer);

beforeEach(() => {
	library.copies.clear();
	library.pageSources.clear();
});

describe("probeScannedFile (LESE-414.4)", () => {
	it("fingerprints the file's own bytes, even when the probe takes the buffer over", async () => {
		const a = await probeScannedFile(scanned("a.pdf", "%PDF same bytes"));
		const b = await probeScannedFile(scanned("b.pdf", "%PDF same bytes"));
		const other = await probeScannedFile(scanned("c.pdf", "%PDF other bytes"));
		expect(a.sha256).toBe(await shaOf("%PDF same bytes"));
		expect(b.sha256).toBe(a.sha256);
		expect(other.sha256).not.toBe(a.sha256);
		expect(a.libraryBook).toBeNull();
	});

	it("knows a file the library holds as a book copy or as a page book's source", async () => {
		library.copies.add(await shaOf("%PDF kept copy"));
		library.pageSources.add(await shaOf("%PDF page book"));
		expect((await probeScannedFile(scanned("a.pdf", "%PDF kept copy"))).libraryBook).not.toBeNull();
		expect((await probeScannedFile(scanned("b.pdf", "%PDF page book"))).libraryBook).not.toBeNull();
		expect((await probeScannedFile(scanned("c.pdf", "%PDF new"))).libraryBook).toBeNull();
	});
});
