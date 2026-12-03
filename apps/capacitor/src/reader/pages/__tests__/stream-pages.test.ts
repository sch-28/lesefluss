import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { describe, expect, it, vi } from "vitest";

const decoding = vi.hoisted(() => ({ held: null as (() => void)[] | null }));

vi.mock("../comic-draw", async (original) => ({
	...(await original<typeof import("../comic-draw")>()),
	drawImage: async (bytes: Uint8Array) => {
		const held = decoding.held;
		if (held) await new Promise<void>((resolve) => held.push(resolve));
		return { bytes };
	},
}));

import type { PageStream } from "@/services/connectors/storage-source";
import { openBookPages } from "../open-pages";
import { pageFailMessage, pageFailReasonOf, pageFailRetries } from "../page-fail";
import type { PagesFile } from "../pages-file";
import { streamRenderer } from "../stream-pages";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeStream(count: number, page: (index: number) => Promise<Uint8Array>) {
	const readPage = vi.fn((index: number) => page(index));
	const stream: PageStream = { count, readPage };
	return { stream, readPage };
}

const picture = async (index: number) => pngHeader(600 + index, 900);

describe("a comic read page by page from a catalog (LESE-270.8)", () => {
	it("measures a page from its own bytes and fetches the next pages ahead", async () => {
		const { stream, readPage } = fakeStream(10, picture);
		const renderer = streamRenderer(stream, 10);
		expect(await renderer.measure(3)).toEqual({ width: 603, height: 900 });
		await settle();
		expect(readPage.mock.calls.map(([index]) => index)).toEqual([3, 4, 5]);
		await renderer.measure(4);
		expect(readPage).toHaveBeenCalledTimes(4);
		expect(readPage.mock.calls.at(-1)?.[0]).toBe(6);
	});

	it("shows the book's page count; a page the stream lacks fails alone, without a request", async () => {
		const { stream, readPage } = fakeStream(3, picture);
		const renderer = streamRenderer(stream, 5);
		expect(renderer.pageCount).toBe(5);
		const err = await renderer.measure(4).catch((e: unknown) => e);
		expect(pageFailReasonOf(err)).toBe("missing");
		expect(pageFailRetries("missing")).toBe(false);
		expect(pageFailMessage("missing")).toMatch(/the catalog doesn't have it/);
		expect(readPage).not.toHaveBeenCalledWith(4);
		expect(await renderer.measure(2)).toEqual({ width: 602, height: 900 });
	});

	it("names a page past the limits or not a picture, and the other pages still load", async () => {
		const { stream } = fakeStream(4, async (index) => {
			if (index === 1) throw new Error("COMIC_PAGE_TOO_LARGE");
			if (index === 2) throw new Error("COMIC_PAGE_NOT_IMAGE");
			return pngHeader(100, 100);
		});
		const renderer = streamRenderer(stream, 4);
		expect(pageFailReasonOf(await renderer.measure(1).catch((e: unknown) => e))).toBe("too-large");
		expect(pageFailReasonOf(await renderer.measure(2).catch((e: unknown) => e))).toBe("not-image");
		expect(await renderer.measure(3)).toEqual({ width: 100, height: 100 });
	});

	it("tries a page that failed to come afresh, and keeps one that came", async () => {
		let fail = true;
		const { stream, readPage } = fakeStream(2, async (index) => {
			if (fail) throw new Error("SOURCE_UNREACHABLE");
			return pngHeader(10 + index, 10);
		});
		const renderer = streamRenderer(stream, 2);
		expect(pageFailReasonOf(await renderer.measure(0).catch((e: unknown) => e))).toBe("connection");
		await settle();
		fail = false;
		expect(await renderer.measure(0)).toEqual({ width: 10, height: 10 });
		await settle();
		const calls = readPage.mock.calls.length;
		await renderer.measure(1);
		expect(readPage.mock.calls.length).toBe(calls);
	});

	it("reads at most three pages at once, and asks no page again once measured", async () => {
		let running = 0;
		let most = 0;
		const { stream, readPage } = fakeStream(40, async (index) => {
			running++;
			most = Math.max(most, running);
			await settle();
			running--;
			return pngHeader(10, 10 + index);
		});
		const renderer = streamRenderer(stream, 40);
		for (let index = 0; index < 30; index++) await renderer.measure(index);
		await settle();
		expect(most).toBeLessThanOrEqual(3);
		const before = readPage.mock.calls.length;
		await renderer.measure(0);
		expect(readPage.mock.calls.length).toBe(before);
	});

	it("keeps only the last twelve pages, so drawing a far page fetches it again", async () => {
		const { stream, readPage } = fakeStream(40, picture);
		const renderer = streamRenderer(stream, 40);
		const signal = new AbortController().signal;
		await renderer.draw(0, 1, signal);
		await renderer.draw(1, 1, signal);
		expect(readPage.mock.calls.filter(([index]) => index === 0)).toHaveLength(1);
		for (let index = 2; index < 20; index++) await renderer.draw(index, 1, signal);
		await settle();
		await renderer.draw(0, 1, signal);
		expect(readPage.mock.calls.filter(([index]) => index === 0)).toHaveLength(2);
	});

	it("keeps no more than 96 MB of pages", async () => {
		const big = 33 * 1024 * 1024;
		const { stream, readPage } = fakeStream(10, async () => new Uint8Array(big));
		const renderer = streamRenderer(stream, 10);
		const signal = new AbortController().signal;
		await renderer.draw(0, 1, signal);
		await settle();
		await renderer.draw(3, 1, signal);
		await settle();
		await renderer.draw(0, 1, signal);
		expect(readPage.mock.calls.filter(([index]) => index === 0)).toHaveLength(2);
	});

	it("opens from a streamed file whose format is pse, and its failure says keep offline", async () => {
		const { stream } = fakeStream(2, picture);
		const release = vi.fn();
		const file: PagesFile = {
			key: "stream:c1:x",
			format: async () => "pse",
			open: async () => {
				throw new Error("STREAM_KEEP_OFFLINE");
			},
			hold: () => release,
			openPageStream: async () => ({ stream, pageCount: 2 }),
		};
		const renderer = await openBookPages(file);
		expect(renderer.pageCount).toBe(2);
		await renderer.close();
		expect(release).toHaveBeenCalledTimes(1);

		const failing: PagesFile = {
			...file,
			openPageStream: async () => {
				throw new Error("SOURCE_NO_RANGES");
			},
		};
		await expect(openBookPages(failing)).rejects.toMatchObject({ reason: "keep-offline" });
		expect(release).toHaveBeenCalledTimes(2);
	});

	it("decodes up to three pages at once; a fourth waits for a lane", async () => {
		const { stream } = fakeStream(6, picture);
		const renderer = streamRenderer(stream, 6);
		const held: (() => void)[] = [];
		decoding.held = held;
		try {
			const signal = new AbortController().signal;
			const draws = [0, 1, 2, 3].map((index) => renderer.draw(index, 1, signal));
			await vi.waitFor(() => expect(held).toHaveLength(3));
			await settle();
			expect(held).toHaveLength(3);
			expect(renderer.drawsAtOnce).toBe(3);
			held.shift()?.();
			await vi.waitFor(() => expect(held).toHaveLength(3));
			for (const release of held.splice(0)) release();
			await Promise.all(draws);
		} finally {
			decoding.held = null;
		}
	});
});
