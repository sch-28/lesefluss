// @vitest-environment node
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "../src/services/ambience/pieces.json";
import { RATE } from "./build-ambience-loops.mjs";
import {
	checkEvidence,
	EVIDENCE,
	id3Tag,
	LIMITS,
	limitProblems,
	originalFile,
	PIECES,
	tagPiece,
	trimSilence,
} from "./build-music.mjs";

const data = Buffer.from("a recording");
const piece = {
	id: "piece",
	original: "piece.flac",
	download: "https://audio.example/piece.flac",
	sha256: createHash("sha256").update(data).digest("hex"),
	performer: "A Pianist",
	licence: "CC0 1.0",
	licenceUrl: "https://licence.example/",
};

let dir;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "music-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("originals (LESE-435.2)", () => {
	it("fetches a missing original once and reads the archive after that", async () => {
		const fetchData = vi.fn(async () => data);
		const archive = path.join(dir, "originals");
		await originalFile(piece, archive, fetchData);
		const file = await originalFile(piece, archive, fetchData);
		expect(fs.readFileSync(file)).toEqual(data);
		expect(fetchData.mock.calls).toEqual([[piece.download]]);
	});

	it("fails on another file than the pinned one and does not archive it", async () => {
		const other = async () => Buffer.from("another recording");
		await expect(originalFile(piece, dir, other)).rejects.toThrow(/not the pinned original/);
		expect(fs.readdirSync(dir)).toEqual([]);

		fs.writeFileSync(path.join(dir, piece.original), "another recording");
		const fetchData = vi.fn();
		await expect(originalFile(piece, dir, fetchData)).rejects.toThrow(/not the pinned original/);
		expect(fetchData).not.toHaveBeenCalled();
	});
});

describe("licence evidence (LESE-435.2)", () => {
	const statement = {
		page: "page.txt",
		url: "https://pianist.example/",
		statedBy: "A Pianist",
		quote: "I release this into the public domain.",
	};
	const { sha256, download, performer, licence, licenceUrl } = piece;
	const record = {
		...{ sha256, download, performer, licence, licenceUrl },
		readOn: "2026-12-25",
		statements: [statement],
	};
	const save = (evidence, page = "News\nI release this\ninto the public domain.") => {
		fs.mkdirSync(path.join(dir, piece.id), { recursive: true });
		fs.writeFileSync(path.join(dir, piece.id, "evidence.json"), JSON.stringify(evidence));
		fs.writeFileSync(path.join(dir, piece.id, "page.txt"), page);
	};

	it("accepts a full record whose quote is on the saved page", () => {
		save(record);
		expect(() => checkEvidence(piece, dir)).not.toThrow();
	});

	it("fails without a record", () => {
		expect(() => checkEvidence(piece, dir)).toThrow(/no evidence record/);
	});

	it.each([
		["another original", { ...record, sha256: "0" }],
		["another licence", { ...record, licenceUrl: "https://other.example/" }],
		["no date", { ...record, readOn: undefined }],
		["no statement", { ...record, statements: [] }],
		["nobody named", { ...record, statements: [{ ...statement, statedBy: "" }] }],
		["no saved page", { ...record, statements: [{ ...statement, page: "gone.txt" }] }],
		["a quote that is not there", { ...record, statements: [{ ...statement, quote: "All mine" }] }],
	])("fails on a record with %s", (_, evidence) => {
		save(evidence);
		expect(() => checkEvidence(piece, dir)).toThrow(piece.id);
	});
});

describe("trimming (LESE-435.2)", () => {
	const tone = (seconds, db) =>
		Array.from(
			{ length: Math.round(seconds * RATE) },
			(_, i) => Math.SQRT2 * 10 ** (db / 20) * Math.sin((2 * Math.PI * 440 * i) / RATE),
		);
	const peakDb = (samples) =>
		20 * Math.log10(samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0) / Math.SQRT2);

	it("keeps the first note whole behind a short lead-in", () => {
		const out = trimSilence(Float32Array.from([...tone(3, -90), ...tone(5, -40)]));
		expect(out.length / RATE).toBeCloseTo(5.5, 1);
		const note = Math.round(0.5 * RATE);
		expect(peakDb(out.subarray(note - RATE / 10, note - RATE / 50))).toBeLessThan(-85);
		expect(peakDb(out.subarray(note, note + RATE / 50))).toBeCloseTo(-40, 0);
	});

	it("keeps the decay down to -60 dBFS and cuts what is under it", () => {
		const steps = [-30, -40, -50, -58].flatMap((db) => tone(3, db));
		const out = trimSilence(Float32Array.from([...steps, ...tone(8, -75)]));
		expect(out.length / RATE).toBeCloseTo(12, 1);
		expect(peakDb(out.subarray(9.2 * RATE, 9.9 * RATE))).toBeCloseTo(-58, 0);
		expect(Math.abs(out.at(-1))).toBe(0);
	});

	it("refuses silence", () => {
		expect(() => trimSilence(new Float32Array(RATE))).toThrow(/silence/);
	});
});

describe("limits and tag (LESE-435.2)", () => {
	it("names every limit a piece breaks", () => {
		expect(limitProblems({ lufs: -26.9, truePeakDb: -6, rangeLu: 13 })).toEqual([]);
		expect(limitProblems({ lufs: -27.1, truePeakDb: -5.9, rangeLu: 13.1 })).toHaveLength(3);
		expect(limitProblems({ lufs: Number.NaN, truePeakDb: -9, rangeLu: 5 })).toHaveLength(1);
	});

	it("writes a UTF-8 ID3v2.4 tag and moves the segments behind it", () => {
		const page = "https://recording.example/";
		const tag = id3Tag({
			...piece,
			...{ title: "Gymnopédie", composer: "Satie", publisher: "Musopen", page },
			changes: "trimmed",
		});
		expect(tag.subarray(0, 5).toString("latin1")).toBe("ID3\x04\0");
		const size = [...tag.subarray(6, 10)].reduce((sum, byte) => sum * 128 + byte, 0);
		expect(size).toBe(tag.length - 10);
		const frames = {};
		for (let at = 10; at < tag.length; ) {
			const length = [...tag.subarray(at + 4, at + 8)].reduce((sum, byte) => sum * 128 + byte, 0);
			frames[tag.toString("latin1", at, at + 4)] = tag.toString("utf8", at + 10, at + 10 + length);
			at += 10 + length;
		}
		expect(frames).toEqual({
			TIT2: "\x03Gymnopédie",
			TPE1: "\x03A Pianist",
			TCOM: "\x03Satie",
			TPUB: "\x03Musopen",
			TXXX: "\x03Licence\0CC0 1.0",
			WCOP: piece.licenceUrl,
			WOAS: page,
			COMM: "\x03eng\0Changes: trimmed",
		});

		const segments = [
			{ offset: 0, bytes: 3 },
			{ offset: 3, bytes: 2 },
		];
		const tagged = tagPiece(tag, { data: Buffer.from("abcde"), segments, seconds: 40 });
		const read = tagged.segments.map(({ offset, bytes }) =>
			tagged.data.toString("latin1", offset, offset + bytes),
		);
		expect(read).toEqual(["abc", "de"]);
	});
});

describe("the manifest (LESE-435.2)", () => {
	it("holds the cleared pieces only, as pinned, each with evidence", () => {
		const cleared = PIECES.filter(({ pending }) => !pending);
		expect(manifest.pieces.map(({ id }) => id)).toEqual(cleared.map(({ id }) => id));
		for (const source of cleared) {
			const entry = manifest.pieces.find(({ id }) => id === source.id);
			const { composer, title, performer, licence, licenceUrl, page } = source;
			expect(entry).toMatchObject({ composer, title, performer, licence, licenceUrl, page });
			expect(entry.publisher).toBe(source.publisher);
			expect(entry.original).toEqual({ download: source.download, sha256: source.sha256 });
			expect(() => checkEvidence(source, EVIDENCE)).not.toThrow();
		}
	});

	it("holds measured pieces inside the limits, with segments that cover the file", () => {
		expect(manifest.limits).toEqual(LIMITS);
		for (const { hash, bytes, seconds, segments, ...measured } of manifest.pieces) {
			expect(limitProblems(measured), measured.id).toEqual([]);
			expect(hash).toMatch(/^[0-9a-f]{64}$/);
			expect(segments).toHaveLength(Math.max(1, Math.ceil((seconds - 1) / 30)));
			let end = segments[0].offset;
			for (const segment of segments) {
				expect(segment.offset).toBe(end);
				end += segment.bytes;
			}
			expect(end).toBe(bytes);
		}
	});

	it("ships with its pieces in the catalog and in the docs, and no file is unaccounted for (LESE-435.7)", () => {
		expect(manifest.draft).toBe(false);
		const repo = path.join(EVIDENCE, "../../..");
		const music = path.join(repo, "apps/catalog/music");
		const readme = fs.readFileSync(path.join(music, "README.md"), "utf8");
		const checklist = fs.readFileSync(path.join(repo, "docs/exit-checklist-3.0.md"), "utf8");
		// An older encoding stays for released clients, so the README may name more than the manifest.
		for (const name of fs.readdirSync(music).filter((file) => file.endsWith(".mp3"))) {
			expect(readme).toContain(name);
		}
		for (const { id, hash, bytes } of manifest.pieces) {
			const data = fs.readFileSync(path.join(music, `${hash}.mp3`));
			expect(createHash("sha256").update(data).digest("hex"), id).toBe(hash);
			expect(data.length, id).toBe(bytes);
			expect(readme, id).toContain(hash);
			expect(checklist, id).toContain(hash);
		}
	});
});
