import { WordIndex } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import type { PageLine } from "../page-content";
import type { PageRenderer } from "../page-renderer";
import { createPageText, type PageText } from "../page-text";
import { clientRectsOf, wordAt, wordNear } from "../page-text-layer";

const line = (top: number, text: string): PageLine => ({
	top,
	bottom: top + 0.05,
	text,
	runs: [{ text, rect: { x: 0.1, y: top, width: text.length / 100, height: 0.05 } }],
});

function fileOf(pages: PageLine[][]): PageRenderer & { read: ReturnType<typeof vi.fn> } {
	const read = vi.fn(async (index: number) => pages[index] ?? []);
	return {
		pageCount: pages.length,
		size: () => ({ width: 600, height: 800 }),
		measure: async () => ({ width: 600, height: 800 }),
		draw: async () => {
			throw new Error("not drawn");
		},
		close: async () => {},
		textLines: read,
		read,
	};
}

const options = {
	bookId: "book",
	rotation: 0 as const,
	lang: "en",
	version: 2 as const,
	book: null,
};

describe("a PDF's page text", () => {
	it("is none for a book without page text, a comic", () => {
		const { textLines: _, ...comic } = fileOf([]);
		expect(createPageText(comic, options)).toBeNull();
	});

	it("reads each page once, however often it is asked", async () => {
		const file = fileOf([[line(0.1, "one two")]]);
		const text = createPageText(file, options) as PageText;
		expect(text.words(0)).toBeNull();
		const [a, b] = await Promise.all([text.load(0), text.load(0)]);
		expect(a).toBe(b);
		expect(text.words(0)).toBe(a);
		expect(file.read).toHaveBeenCalledTimes(1);
	});

	it("a page that cannot be read has no words, and the reader goes on", async () => {
		const file = fileOf([]);
		file.read.mockRejectedValueOnce(new Error("broken"));
		const text = createPageText(file, options) as PageText;
		expect(await text.load(0)).toEqual([]);
	});

	it("links a page's words to the book's from its mapped start up to the next linked page's", async () => {
		const content = "Intro words here. Alpha beta gamma. Delta epsilon.";
		const index = WordIndex.build(content, 2);
		const map = { starts: [3, null, 6], status: ["lead", "unlinked", "lead"] } as never;
		const file = fileOf([
			[line(0.05, "Page 1"), line(0.1, "Alpha beta gamma.")],
			[line(0.1, "Alpha")],
			[line(0.1, "Delta epsilon.")],
		]);
		const text = createPageText(file, { ...options, book: { index, map } }) as PageText;
		expect((await text.load(0)).map((w) => w.book)).toEqual([null, null, 3, 4, 5]);
		expect((await text.load(1)).map((w) => w.book)).toEqual([null]);
		expect((await text.load(2)).map((w) => w.book)).toEqual([6, 7]);
	});
});

describe("finding a page's words on screen", () => {
	function hostWith(page: number, box: DOMRect) {
		const host = document.createElement("div");
		const surface = document.createElement("div");
		surface.dataset.textSurface = String(page);
		surface.getBoundingClientRect = () => box;
		host.append(surface);
		return host;
	}

	for (const rotation of [0, 90, 180, 270] as const)
		it(`hits the word drawn under the finger on a page turned ${rotation}°`, async () => {
			const text = createPageText(fileOf([[], [line(0.1, "first second"), line(0.3, "third")]]), {
				...options,
				rotation,
			}) as PageText;
			await text.load(1);
			const host = hostWith(1, new DOMRect(50, 20, 300, 400));
			for (const word of [0, 1, 2]) {
				const [shown] = clientRectsOf(host, text, 1, word);
				const middle = { x: shown.x + shown.width / 2, y: shown.y + shown.height / 2 };
				expect(wordAt(host, text, middle)).toEqual({ page: 1, word });
				expect(wordNear(host, text, 1, middle)).toBe(word);
			}
			expect(wordAt(host, text, { x: 10, y: 10 })).toBeNull();
		});

	it("puts a word the page was zoomed to where it is drawn, the zoom being the surface's box", async () => {
		const text = createPageText(fileOf([[line(0.5, "word")]]), options) as PageText;
		await text.load(0);
		const [rect] = clientRectsOf(hostWith(0, new DOMRect(-200, -300, 1200, 1600)), text, 0, 0);
		expect(rect.x).toBeCloseTo(-200 + 0.1 * 1200);
		expect(rect.y).toBeCloseTo(-300 + 0.5 * 1600);
		expect(rect.width).toBeCloseTo(0.04 * 1200);
	});

	it("drags a selection's end to the nearest word on the line under the finger, past the line's end too", async () => {
		const text = createPageText(
			fileOf([[line(0.1, "aa bb"), line(0.3, "cc dd")]]),
			options,
		) as PageText;
		await text.load(0);
		const host = hostWith(0, new DOMRect(0, 0, 100, 100));
		expect(wordNear(host, text, 0, { x: 90, y: 32 })).toBe(3);
		expect(wordNear(host, text, 0, { x: 0, y: 12 })).toBe(0);
	});
});
