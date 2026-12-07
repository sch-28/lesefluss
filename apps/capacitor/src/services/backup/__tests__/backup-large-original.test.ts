// @vitest-environment node
/**
 * A page book's file over 500 MB goes into the backup through the real archive
 * session, in pieces, while the output is drained as it is made (LESE-264.7 ac-2).
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
afterAll(close);

const { addBookWithContent } = await import("../../db/queries/books");
const { writeBackup } = await import("../write-backup");
const { BackupArchive, FILE_CHUNK_BYTES, inThreadChannel } = await import("../archive-client");

/** At the pdf cap: 500 MiB, which is 524 MB. */
const BIG = 500 * 1024 * 1024;

/** Every byte is a function of its offset, so no read needs the whole file. */
function patternRead(offset: number, length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	for (let i = 0; i < length; i += 4096) bytes[i] = ((offset + i) / 4096) & 0xff;
	return bytes;
}

function patternSha(size: number): string {
	const hash = createHash("sha256");
	for (let offset = 0; offset < size; offset += FILE_CHUNK_BYTES) {
		hash.update(patternRead(offset, Math.min(FILE_CHUNK_BYTES, size - offset)));
	}
	return hash.digest("hex");
}

function book(id: string, over: Record<string, unknown> = {}) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "pdf",
		size: 10,
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
		...over,
	};
}

const reads: number[] = [];
const appended: number[] = [];
let drained = 0;
let peakBuffers = 0;
/** Macrotasks that ran while the backup wrote: what a screen gets to draw in. */
let ticks = 0;
let manifest: Awaited<ReturnType<typeof writeBackup>>;
const progress: { book: number; bytes: number; fileShare?: number }[] = [];
let bigSha: string;

beforeAll(async () => {
	bigSha = patternSha(BIG);
	await addBookWithContent(
		book("bigbig01", {
			title: "Atlas 1900",
			positionUnit: "page",
			filePath: `originals/${bigSha}.pdf`,
			originalSha256: bigSha,
			size: BIG,
		}),
		"",
		null,
		null,
		null,
		null,
	);
	await addBookWithContent(
		book("text0001", { fileFormat: "txt", filePath: "originals/t.txt" }),
		"Some words here.",
		null,
		null,
		null,
		null,
	);
	await addBookWithContent(
		book("gone0001", {
			title: "Scan 2019",
			positionUnit: "page",
			filePath: "originals/missing.pdf",
		}),
		"",
		null,
		null,
		null,
		null,
	);

	const session = inThreadChannel();
	const channel = {
		request: (request: Parameters<typeof session.request>[0]) => {
			if (request.type === "append") appended.push(request.bytes.byteLength);
			return session.request(request);
		},
		close: () => {},
	};
	const archive = new BackupArchive(channel, {
		format: "base64",
		append: async (pieces) => {
			for (const piece of pieces) drained += piece.length;
		},
		close: async () => {},
	});
	await archive.open("b.zip", new Date());
	let ticking = true;
	const tick = () => {
		if (!ticking) return;
		ticks++;
		setTimeout(tick, 0);
	};
	setTimeout(tick, 0);
	manifest = await writeBackup(archive, {
		appVersion: "9.9.9",
		now: new Date(Date.UTC(2026, 10, 27)),
		onProgress: ({ book, bytes, fileShare }) => progress.push({ book, bytes, fileShare }),
		openOriginal: async (path) => {
			if (path === `originals/${bigSha}.pdf`) {
				return {
					size: BIG,
					read: async (offset: number, length: number) => {
						reads.push(length);
						peakBuffers = Math.max(peakBuffers, process.memoryUsage().arrayBuffers);
						return patternRead(offset, length);
					},
				};
			}
			if (path === "originals/t.txt") {
				const bytes = new TextEncoder().encode("Some words here.");
				return { size: bytes.length, read: async (o: number, l: number) => bytes.slice(o, o + l) };
			}
			throw new Error("ORIGINAL_MISSING");
		},
	});
	ticking = false;
	await archive.finish();
}, 120_000);

describe("a backup with a file over 500 MB", () => {
	it("completes for every book, the big file whole under its hash", () => {
		expect(manifest.counts).toMatchObject({ books: 3, originals: 2 });
		expect(appended.reduce((sum, n) => sum + n, 0)).toBe(BIG);
		// base64 of at least the file itself left the session as it was made.
		expect(drained).toBeGreaterThan((BIG * 4) / 3);
	});

	it("never reads or sends more than one piece at a time", () => {
		expect(Math.max(...reads)).toBeLessThanOrEqual(FILE_CHUNK_BYTES);
		expect(Math.max(...appended)).toBeLessThanOrEqual(FILE_CHUNK_BYTES);
		expect(peakBuffers).toBeLessThan(BIG / 2);
	});

	it("hands the thread back while it hashes the big file, piece by piece and within each piece", () => {
		expect(ticks).toBeGreaterThan(BIG / FILE_CHUNK_BYTES);
	});

	it("moves while the big file goes in, not only between books", () => {
		const during = progress.filter((p) => p.fileShare !== undefined);
		expect(during.length).toBe(BIG / FILE_CHUNK_BYTES);
		expect(new Set(during.map((p) => p.book)).size).toBe(1);
		for (const [i, p] of during.entries()) {
			expect(p.fileShare).toBe((i * FILE_CHUNK_BYTES) / BIG);
			if (i > 1) expect(p.bytes).toBeGreaterThan(during[i - 1].bytes);
		}
	});

	it("names the book whose file is missing, and why", () => {
		expect(manifest.leftOut).toEqual([
			{ bookId: "gone0001", title: "Scan 2019", reason: "not_here" },
		]);
	});
});
