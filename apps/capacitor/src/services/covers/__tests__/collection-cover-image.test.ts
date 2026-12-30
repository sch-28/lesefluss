import { describe, expect, it, vi } from "vitest";
import {
	COLLECTION_COVER_UPLOAD_MAX_BYTES,
	prepareBookCoverImage,
	prepareCollectionCoverImage,
	prepareGlossaryImage,
	type ReencodeImage,
} from "../collection-cover-image";

function png(width: number, height: number, extra: readonly number[] = []): Blob {
	const bytes = new Uint8Array(33 + extra.length);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12);
	new DataView(bytes.buffer).setUint32(16, width);
	new DataView(bytes.buffer).setUint32(20, height);
	bytes.set(extra, 33);
	return new Blob([bytes]);
}

const encodedPng = new Blob([png(10, 15)], { type: "image/png" });
const reencodeTo =
	(out: Blob | null): ReencodeImage =>
	async () =>
		out;

describe("prepareCollectionCoverImage", () => {
	it("stores a fresh encode of the picture as a data URL, never the original bytes", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		const original = png(1200, 1800, [1, 2, 3, 4]);
		const result = await prepareCollectionCoverImage(original, reencode);
		expect(result).toEqual({
			ok: true,
			image: expect.stringMatching(/^data:image\/png;base64,/),
		});
		expect(reencode).toHaveBeenCalledWith(expect.any(Blob), { width: 1200, height: 1800 });
		const stored = result.ok ? atob(result.image.split(",")[1]) : "";
		expect(stored.length).toBe(encodedPng.size);
	});

	it("reads the type from the bytes: an SVG named .png is refused before any decode", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], "a.png", {
			type: "image/png",
		});
		expect(await prepareCollectionCoverImage(svg, reencode)).toMatchObject({ ok: false });
		expect(reencode).not.toHaveBeenCalled();
	});

	it("refuses a file that is no image", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		const text = new Blob(["hello"], { type: "image/jpeg" });
		expect(await prepareCollectionCoverImage(text, reencode)).toMatchObject({ ok: false });
		expect(reencode).not.toHaveBeenCalled();
	});

	it("refuses a file over the size cap without reading it", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		const big = { size: COLLECTION_COVER_UPLOAD_MAX_BYTES + 1, arrayBuffer: vi.fn() };
		expect(await prepareCollectionCoverImage(big as unknown as Blob, reencode)).toMatchObject({
			ok: false,
		});
		expect(big.arrayBuffer).not.toHaveBeenCalled();
	});

	it("refuses a header that declares more pixels than may be decoded", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		expect(await prepareCollectionCoverImage(png(20_000, 20_000), reencode)).toMatchObject({
			ok: false,
		});
		expect(reencode).not.toHaveBeenCalled();
	});

	it("refuses when the platform cannot encode or the decode fails", async () => {
		expect(await prepareCollectionCoverImage(png(10, 10), reencodeTo(null))).toMatchObject({
			ok: false,
		});
		const throwing: ReencodeImage = async () => {
			throw new Error("decode failed");
		};
		expect(await prepareCollectionCoverImage(png(10, 10), throwing)).toMatchObject({ ok: false });
	});

	it("refuses an encode that is still over the stored size cap", async () => {
		const huge = new Blob([png(10, 10, new Array(60_000).fill(7))], { type: "image/png" });
		expect(await prepareCollectionCoverImage(png(10, 10), reencodeTo(huge))).toMatchObject({
			ok: false,
		});
	});

	it("refuses an encode in a type the server does not take", async () => {
		const gif = new Blob(["GIF89a\x01\x00\x01\x00"], { type: "image/gif" });
		expect(await prepareCollectionCoverImage(png(10, 10), reencodeTo(gif))).toMatchObject({
			ok: false,
		});
	});
});

describe("prepareGlossaryImage", () => {
	it("refuses a picture whose encode is over the glossary cap", async () => {
		const big = new Blob([png(10, 10, new Array(13_000).fill(7))], { type: "image/png" });
		expect(await prepareGlossaryImage(png(10, 10), reencodeTo(big))).toMatchObject({ ok: false });
	});

	it("stores a small encode", async () => {
		expect(await prepareGlossaryImage(png(400, 300), reencodeTo(encodedPng))).toMatchObject({
			ok: true,
		});
	});
});

describe("prepareBookCoverImage", () => {
	it("refuses an SVG named .png before any decode", async () => {
		const reencode = vi.fn(reencodeTo(encodedPng));
		const svg = new File(["<svg/>"], "a.png", { type: "image/png" });
		expect(await prepareBookCoverImage(svg, reencode)).toMatchObject({ ok: false });
		expect(reencode).not.toHaveBeenCalled();
	});
});
