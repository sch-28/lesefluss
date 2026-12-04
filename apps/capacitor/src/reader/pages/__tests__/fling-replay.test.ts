import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openImagePages } from "../image-pages";
import type { PageRenderer } from "../page-renderer";
import type { PagesFile } from "../pages-file";
import { createRenderScheduler } from "../render-scheduler";
import { stripWindow } from "../strip-window";

const PAGES = 44;
/** A big page's decode on the phone (LESE-349 bug report). */
const DECODE_MS = 250;
/** A strong fling passes a page about this often. */
const FLING_PAGE_MS = 40;

/** An opaque 2000x3000 page, drawn as an `<img>`. */
const page = () => {
	const head = pngHeader(2000, 3000);
	return new Uint8Array([...head, 0, 0, 0, 0, ...new TextEncoder().encode("IDAT"), 0, 0, 0, 0]);
};

/** As Chromium measured: a decode settles after its time, never when its src is taken away mid-way. */
function engineDecode(this: HTMLImageElement) {
	return new Promise<void>((resolve) => {
		setTimeout(() => {
			if (this.hasAttribute("src")) resolve();
		}, DECODE_MS);
	});
}

async function openComic(
	readPage: (bytes: Uint8Array) => Promise<Uint8Array> = async (bytes) => bytes,
): Promise<PageRenderer> {
	const bytes = page();
	const file = {
		key: "fling.cbz",
		format: async () => "cbz",
		open: async () => ({ size: 0, read: async () => new Uint8Array() }),
		hold: () => () => {},
	} satisfies PagesFile;
	return openImagePages(file, async () => ({
		comic: {
			pages: Array.from({ length: PAGES }, (_, i) => ({ name: `${i}.png`, size: bytes.length })),
			info: null,
			coverIndex: null,
			doublePages: new Set(),
			readPage: () => readPage(bytes),
			readPageHead: async () => bytes,
		} as never,
		direction: undefined,
	}));
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(engineDecode);
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:page");
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("a strong fling through a comic strip and back (LESE-349)", () => {
	it("draws every page on screen once the flings end", async () => {
		const renderer = await openComic();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 80 });
		const showAt = (at: number, heading: 1 | -1) => {
			const { visible, around } = stripWindow(
				{ first: at, middle: at, last: Math.min(PAGES - 1, at + 1), heading },
				PAGES,
				false,
			);
			scheduler.showPages(visible, around, () => 0.5);
		};
		showAt(0, 1);
		await vi.advanceTimersByTimeAsync(1000);
		for (let at = 1; at < PAGES; at++) {
			showAt(at, 1);
			await vi.advanceTimersByTimeAsync(FLING_PAGE_MS);
		}
		for (let at = PAGES - 2; at >= 0; at--) {
			showAt(at, -1);
			await vi.advanceTimersByTimeAsync(FLING_PAGE_MS);
		}
		await vi.advanceTimersByTimeAsync(5000);
		expect([0, 1].map((index) => scheduler.state(index).status)).toEqual(["drawn", "drawn"]);
		scheduler.close();
		await renderer.close();
	});

	it("frees the slot of every draw aborted while it reads or decodes, so the next page still draws", async () => {
		let finishRead = () => {};
		let reads = 0;
		const renderer = await openComic((bytes) =>
			reads++ === 0
				? new Promise((resolve) => {
						finishRead = () => resolve(bytes);
					})
				: Promise.resolve(bytes),
		);
		const aborts = [0, 1, 2, 3].map(() => new AbortController());
		const left = aborts.map((abort, index) =>
			renderer.draw(index, 0.5, abort.signal).catch((err: Error) => err.name),
		);
		const next = renderer.draw(4, 0.5, new AbortController().signal);
		await vi.advanceTimersByTimeAsync(DECODE_MS / 2);
		for (const abort of aborts) abort.abort();
		finishRead();
		await vi.advanceTimersByTimeAsync(DECODE_MS * 4);
		expect(await Promise.all(left)).toEqual([
			"AbortError",
			"AbortError",
			"AbortError",
			"AbortError",
		]);
		expect((await next).scale).toBe(0.5);
		await renderer.close();
	});
});
