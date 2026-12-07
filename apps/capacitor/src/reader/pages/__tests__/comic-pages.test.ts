import { bytesSource, COMIC_MAX_INFLATED_BYTES } from "@lesefluss/book-import/comic/archive";
import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { buildCbz, comicInfoXml, pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { buildEpub, LANDSCAPE_PNG_BASE64 } from "@lesefluss/book-import/test-fixtures/build-epub";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keptFile, type PagesFile } from "../pages-file";

const io = vi.hoisted(() => ({ read: vi.fn(), pdf: vi.fn() }));
vi.mock("@/services/originals", () => ({ openOriginal: io.read }));
vi.mock("../pdf-pages", () => ({ openPdfPages: io.pdf }));

const { openComicPages } = await import("../comic-pages");
const { drawImage } = await import("../comic-draw");
const { isOpaque } = await import("../bitmap-canvas");
const { openBookPages } = await import("../open-pages");
const { PagesOpenFailure } = await import("../page-errors");
const { isHeld } = await import("@/services/originals/locks");

const decode = vi.fn();
const ctx = {
	fillStyle: "",
	fillRect: vi.fn(),
	drawImage: vi.fn(),
	transferFromImageBitmap: vi.fn(),
};

beforeEach(() => {
	decode.mockImplementation(async (_blob: Blob, options?: ImageBitmapOptions) => ({
		width: options?.resizeWidth ?? 800,
		height: options?.resizeHeight ?? 1200,
		close: vi.fn(),
	}));
	vi.stubGlobal("createImageBitmap", decode);
	// The canvas path; an opaque page shown as an `<img>` is image-page.test.ts's.
	vi.stubGlobal("HTMLImageElement", undefined);
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		ctx as unknown as CanvasRenderingContext2D,
	);
});

afterEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const reasonOf = (promise: Promise<unknown>) =>
	promise.then(
		() => "opened",
		(err) => (err instanceof PagesOpenFailure ? err.reason : `not a PagesOpenFailure: ${err}`),
	);

const page = (name: string, data = pngHeader(800, 1200)) => ({ name, data, deflate: true });

async function comicSource(entries: Parameters<typeof buildCbz>[0]["entries"]) {
	return bytesSource(await buildCbz({ entries }));
}

describe("opening a comic's pages", () => {
	it("names each way it can fail", async () => {
		io.read.mockRejectedValueOnce(new Error("FILE_READ_FAILED"));
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("unreadable");

		io.read.mockResolvedValueOnce(await comicSource([{ ...page("1.png"), flags: 1 }]));
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("encrypted");
		io.read.mockResolvedValueOnce(await comicSource([page("notes.txt")]));
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("damaged");
		io.read.mockResolvedValueOnce(bytesSource(new TextEncoder().encode("not a zip").buffer));
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("damaged");
		io.read.mockResolvedValueOnce(
			await comicSource([{ ...page("1.png"), declaredSize: 512 * 1024 * 1024 }]),
		);
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("too-large");
	});

	it("opens a streamed comic whose pages together inflate past the comic cap, a kept one not (LESE-366)", async () => {
		const each = ZIP_LIMITS.entryBytes;
		const count = Math.floor(COMIC_MAX_INFLATED_BYTES / each) + 1;
		const source = await comicSource(
			Array.from({ length: count }, (_, i) => ({
				...page(`${i}.png`),
				declaredSize: each,
				declaredCompressedSize: each,
			})),
		);
		const streamed: PagesFile = {
			key: "stream:a",
			isStreamed: true,
			format: async () => "cbz",
			open: async () => source,
			hold: () => () => {},
		};
		const pages = await openComicPages(streamed);
		expect(pages.pageCount).toBe(count);
		await pages.close();
		io.read.mockResolvedValueOnce(source);
		expect(await reasonOf(openComicPages(keptFile("originals/a.cbz")))).toBe("too-large");
	});

	it("opens a .cbz as a comic and anything else as a PDF", async () => {
		io.read.mockResolvedValue(await comicSource([page("2.png"), page("1.png")]));
		const pages = await openBookPages(keptFile("originals/abc.CBZ"));
		expect(pages.pageCount).toBe(2);
		expect(pages.textLines).toBeUndefined();
		await pages.close();
		expect(io.pdf).not.toHaveBeenCalled();
		await openBookPages(keptFile("originals/abc.pdf"));
		expect(io.pdf.mock.calls[0]?.[0]?.key).toBe("originals/abc.pdf");
	});

	it("offers a manga's right-to-left reading from its ComicInfo, and nothing for any other comic", async () => {
		const info = (manga: string) => ({
			name: "ComicInfo.xml",
			data: new TextEncoder().encode(`<ComicInfo><Manga>${manga}</Manga></ComicInfo>`),
		});
		io.read.mockResolvedValueOnce(await comicSource([page("1.png"), info("YesAndRightToLeft")]));
		const manga = await openComicPages(keptFile("originals/m.cbz"));
		expect(manga.direction).toBe("rtl");
		await manga.close();
		io.read.mockResolvedValueOnce(await comicSource([page("1.png"), info("No")]));
		const comic = await openComicPages(keptFile("originals/c.cbz"));
		expect(comic.direction).toBeUndefined();
		await comic.close();
	});

	it("gives double page the comic's cover and its double pages", async () => {
		const info = {
			name: "ComicInfo.xml",
			data: comicInfoXml(
				'<Pages><Page Image="1" Type="FrontCover"/><Page Image="2" DoublePage="true"/></Pages>',
			),
		};
		io.read.mockResolvedValueOnce(
			await comicSource([page("1.png"), page("2.png"), page("3.png"), info]),
		);
		const comic = await openComicPages(keptFile("originals/c.cbz"));
		expect(comic.coverIndex).toBe(1);
		expect([...(comic.doublePages ?? [])]).toEqual([2]);
		await comic.close();
	});

	it("opens a fixed-layout .epub as its page pictures, right to left with its spread hints", async () => {
		const bytes = await buildEpub({
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			spineAttributes: 'page-progression-direction="rtl"',
			chapters: [1, 2].map((n) => ({
				id: `p${n}`,
				href: `p${n}.xhtml`,
				body: `<img src="p${n}.png"/>`,
				spineProperties: n === 1 ? "rendition:page-spread-center" : undefined,
			})),
			images: [1, 2].map((n) => ({
				href: `p${n}.png`,
				base64: LANDSCAPE_PNG_BASE64,
				mediaType: "image/png",
			})),
		});
		io.read.mockResolvedValueOnce(bytesSource(bytes));
		const pages = await openBookPages(keptFile("originals/abc.epub"));
		expect(pages.pageCount).toBe(2);
		expect(pages.direction).toBe("rtl");
		expect(pages.spreadHints).toEqual(["center", null]);
		await pages.close();
		const text = await buildEpub({
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			chapters: [{ id: "c1", href: "c1.xhtml", body: '<img src="none.png"/>' }],
		});
		io.read.mockResolvedValueOnce(bytesSource(text));
		expect(await reasonOf(openBookPages(keptFile("originals/t.epub")))).toBe("damaged");
		expect(io.pdf).not.toHaveBeenCalled();
	});

	it("lays a fixed-layout text page out in a frame that can run and reach nothing", async () => {
		const bytes = await buildEpub({
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			chapters: [
				{ id: "p1", href: "p1.xhtml", body: '<img src="p1.png"/>' },
				{
					id: "p2",
					href: "p2.xhtml",
					head: '<meta name="viewport" content="width=600, height=800"/>',
					body: '<p onclick="x()">Text</p><script>parent.x = 1</script>',
				},
			],
			images: [{ href: "p1.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
		});
		io.read.mockResolvedValueOnce(bytesSource(bytes));
		const pages = await openBookPages(keptFile("originals/abc.epub"));
		expect(pages.pageCount).toBe(2);
		expect(pages.size(1)).toEqual({ width: 600, height: 800 });
		expect(await pages.measure(1)).toEqual({ width: 600, height: 800 });
		const drawn = await pages.draw(1, 0.5, new AbortController().signal);
		const frame = drawn.element.querySelector("iframe");
		expect(frame?.getAttribute("sandbox")).toBe("");
		expect(frame?.style.pointerEvents).toBe("none");
		expect(frame?.srcdoc).toContain("<p>Text</p>");
		expect(frame?.srcdoc).not.toMatch(/<script|onclick/);
		drawn.release();
		expect(drawn.element.querySelector("iframe")).toBeNull();
		await pages.close();
	});

	it("fails only a text page that names no size, and still draws the picture page after it", async () => {
		const bytes = await buildEpub({
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			chapters: [
				{ id: "p1", href: "p1.xhtml", body: "<p>No size</p>" },
				{ id: "p2", href: "p2.xhtml", body: '<img src="p1.png"/>' },
			],
			images: [{ href: "p1.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
		});
		io.read.mockResolvedValueOnce(bytesSource(bytes));
		const pages = await openBookPages(keptFile("originals/abc.epub"));
		expect(pages.pageCount).toBe(2);
		const signal = new AbortController().signal;
		await expect(pages.draw(0, 1, signal)).rejects.toThrow("EPUB_FIXED_LAYOUT");
		const picture = await pages.draw(1, 1, signal);
		expect(picture.element).toBeTruthy();
		picture.release();
		await pages.close();
	});

	it("keeps the original from the sweep while the book is open, and only then", async () => {
		io.read.mockResolvedValue(await comicSource([page("1.png")]));
		const pages = await openComicPages(keptFile("originals/abc.cbz"));
		expect(isHeld("abc.cbz")).toBe(true);
		await pages.close();
		expect(isHeld("abc.cbz")).toBe(false);

		io.read.mockResolvedValue(await comicSource([page("notes.txt")]));
		await reasonOf(openComicPages(keptFile("originals/abc.cbz")));
		expect(isHeld("abc.cbz"), "a failed open lets go at once").toBe(false);
	});

	it("marks a comic streamed from the user's storage, so the strip measures only pages near the reader (LESE-331)", async () => {
		const source = await comicSource([page("1.png"), page("2.png")]);
		io.read.mockResolvedValue(source);
		const kept = await openBookPages(keptFile("originals/a.cbz"));
		expect(kept.isStreamed).toBeUndefined();
		const streamed = await openBookPages({
			key: "stream:c:a.cbz",
			isStreamed: true,
			format: async () => "cbz",
			open: async () => source,
			hold: () => () => {},
		});
		expect(streamed.isStreamed).toBe(true);
	});

	it("measures a page from its header alone, by range", async () => {
		const big = new Uint8Array(2 * 1024 * 1024);
		big.set(pngHeader(1000, 1500));
		const source = await comicSource([{ name: "1.png", data: big }]);
		const reads: number[] = [];
		io.read.mockResolvedValue({
			size: source.size,
			read: (offset: number, length: number) => {
				reads.push(length);
				return source.read(offset, length);
			},
		});
		const pages = await openComicPages(keptFile("originals/a.cbz"));
		reads.length = 0;
		expect(pages.size(0)).toBeNull();
		expect(await pages.measure(0)).toEqual({ width: 1000, height: 1500 });
		expect(pages.size(0)).toEqual({ width: 1000, height: 1500 });
		expect(Math.max(...reads)).toBeLessThan(big.byteLength / 4);
		await pages.close();
	});

	it("streamed, measures two pages at once and never reads one whose measure was dropped while it waited (LESE-393)", async () => {
		const source = await comicSource(
			["1.png", "2.png", "3.png", "4.png"].map((name) => page(name)),
		);
		const held: (() => void)[] = [];
		let reads = 0;
		let isHolding = false;
		const streamed: PagesFile = {
			key: "stream:c:a.cbz",
			isStreamed: true,
			format: async () => "cbz",
			open: async () => ({
				size: source.size,
				read: async (offset: number, length: number) => {
					reads++;
					if (isHolding) await new Promise<void>((resolve) => held.push(resolve));
					return source.read(offset, length);
				},
			}),
			hold: () => () => {},
		};
		const pages = await openComicPages(streamed);
		isHolding = true;
		reads = 0;
		const passed = new AbortController();
		const measuring = [pages.measure(0), pages.measure(1)];
		const dropped = pages.measure(2, passed.signal);
		const landed = pages.measure(3);
		await vi.waitFor(() => expect(held).toHaveLength(2));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(reads, "a third measure waits").toBe(2);
		passed.abort();
		isHolding = false;
		for (const release of held.splice(0)) release();
		await expect(dropped).rejects.toMatchObject({ name: "AbortError" });
		await Promise.all([...measuring, landed]);
		expect(pages.size(2), "the dropped page was never read").toBeNull();
		expect(pages.size(3)).toEqual({ width: 800, height: 1200 });
		await pages.close();
	});

	const heldStream = async (names: string[]) => {
		const source = await comicSource(names.map((name) => page(name)));
		const state = { held: [] as (() => void)[], offsets: [] as number[], isHolding: false };
		const file: PagesFile = {
			key: "stream:c:a.cbz",
			isStreamed: true,
			format: async () => "cbz",
			open: async () => ({
				size: source.size,
				read: async (offset: number, length: number) => {
					state.offsets.push(offset);
					if (state.isHolding) await new Promise<void>((resolve) => state.held.push(resolve));
					return source.read(offset, length);
				},
			}),
			hold: () => () => {},
		};
		return { file, state };
	};

	it("streamed, measures of one page share its read, and one dropped by its caller goes on for the other (LESE-395)", async () => {
		const { file, state } = await heldStream(["1.png", "2.png", "3.png"]);
		const pages = await openComicPages(file);
		state.isHolding = true;
		state.offsets = [];
		const blocking = [pages.measure(0), pages.measure(1)];
		await vi.waitFor(() => expect(state.held).toHaveLength(2));
		const passed = new AbortController();
		const dropped = pages.measure(2, passed.signal);
		const still = pages.measure(2);
		passed.abort();
		state.isHolding = false;
		for (const release of state.held.splice(0)) release();
		await expect(dropped).rejects.toMatchObject({ name: "AbortError" });
		expect(await still).toEqual({ width: 800, height: 1200 });
		await Promise.all(blocking);
		expect(
			state.offsets,
			"page 3 read once (header and head), for the measure still wanted",
		).toHaveLength(6);

		const other = await heldStream(["1.png", "2.png", "3.png"]);
		const fresh = await openComicPages(other.file);
		other.state.offsets = [];
		const both = await Promise.all([
			fresh.measure(1),
			fresh.measure(1, new AbortController().signal),
		]);
		expect(both[0]).toEqual(both[1]);
		expect(other.state.offsets, "two measures of one page, one read").toHaveLength(2);
		await fresh.close();
		await pages.close();
	});

	it("streamed, reads the landed page first once the passed pages' measures are dropped, in the place of a passed measure it shares (LESE-395)", async () => {
		const names = ["1.png", "2.png", "3.png", "4.png", "5.png"];
		const offsetsOf = async (index: number) => {
			const { file, state } = await heldStream(names);
			const alone = await openComicPages(file);
			state.offsets = [];
			await alone.measure(index);
			await alone.close();
			return state.offsets;
		};
		const passedReads = [...(await offsetsOf(0)), ...(await offsetsOf(1))];
		const landedReads = await offsetsOf(2);
		const neighbourReads = await offsetsOf(4);
		const { file, state } = await heldStream(names);
		const pages = await openComicPages(file);
		state.isHolding = true;
		state.offsets = [];
		const blocking = [pages.measure(0), pages.measure(1)];
		await vi.waitFor(() => expect(state.held).toHaveLength(2));
		const passed = new AbortController();
		const dropped = [pages.measure(2, passed.signal), pages.measure(3, passed.signal)];
		const shown = new AbortController();
		const landed = pages.measure(2, shown.signal);
		const neighbour = pages.measure(4, shown.signal);
		passed.abort();
		state.isHolding = false;
		for (const release of state.held.splice(0)) release();
		await Promise.allSettled(dropped);
		await Promise.all([...blocking, landed, neighbour]);
		expect(
			state.offsets.filter((offset) => !passedReads.includes(offset)),
			"after the two measures already reading, the landed page, then its neighbour; the passed page 4 is not read",
		).toEqual([...landedReads, ...neighbourReads]);
		await pages.close();
	});

	it("refuses a page that is not an image by its bytes, whatever its name", async () => {
		io.read.mockResolvedValue(
			await comicSource([page("1.png", new TextEncoder().encode("<svg></svg>"))]),
		);
		const pages = await openComicPages(keptFile("originals/a.cbz"));
		await expect(pages.measure(0)).rejects.toThrow("COMIC_PAGE_NOT_IMAGE");
		await expect(pages.draw(0, 1, new AbortController().signal)).rejects.toThrow(
			"COMIC_PAGE_NOT_IMAGE",
		);
		expect(decode).not.toHaveBeenCalled();
		await pages.close();
	});
});

describe("turning quickly", () => {
	it("decodes up to three pages at once and skips a page aborted while it waited", async () => {
		const names = ["1.png", "2.png", "3.png", "4.png", "5.png"];
		io.read.mockResolvedValue(await comicSource(names.map((name) => page(name))));
		const pages = await openComicPages(keptFile("originals/a.cbz"));
		expect(pages.drawsAtOnce).toBe(3);
		const finish: (() => void)[] = [];
		for (let i = 0; i < 3; i++)
			decode.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish.push(() => resolve({ width: 800, height: 1200, close: vi.fn() }));
					}),
			);
		const first = new AbortController();
		const skipped = new AbortController();
		const drawing = pages.draw(0, 1, first.signal);
		const running = [
			pages.draw(1, 1, new AbortController().signal),
			pages.draw(2, 1, new AbortController().signal),
		];
		const waiting = pages.draw(3, 1, skipped.signal);
		const last = pages.draw(4, 1, new AbortController().signal);
		await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(3));
		first.abort();
		skipped.abort();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(decode, "nothing more starts while three decodes run").toHaveBeenCalledTimes(3);
		finish[0]();
		await expect(drawing).rejects.toMatchObject({ name: "AbortError" });
		await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
		expect((await last).scale).toBe(1);
		expect(decode).toHaveBeenCalledTimes(4);
		for (const done of finish.slice(1)) done();
		await Promise.all(running);
		await pages.close();
	});
});

describe("drawing a comic page", () => {
	const signal = () => new AbortController().signal;

	/** A PNG header of colour type `colour` (6: with alpha), with `chunks` named after IHDR. */
	const png = (colour: number, ...chunks: string[]) => {
		const head = pngHeader(800, 1200);
		head[25] = colour;
		const tail = chunks.flatMap((name) => [
			0,
			0,
			0,
			0,
			...new TextEncoder().encode(name),
			0,
			0,
			0,
			0,
		]);
		return new Uint8Array([...head, ...tail]);
	};

	it("decodes no larger than it is drawn, a page with transparency on white, and frees the canvas on release", async () => {
		const drawn = await drawImage(png(6), 0.5, signal());
		expect(decode.mock.calls[0][1]).toMatchObject({ resizeWidth: 400, resizeHeight: 600 });
		const canvas = drawn.element as HTMLCanvasElement;
		expect([canvas.width, canvas.height]).toEqual([400, 600]);
		expect(drawn.scale).toBe(0.5);
		expect(ctx.fillStyle).toBe("#ffffff");
		const bitmap = await decode.mock.results[0].value;
		expect(bitmap.close).toHaveBeenCalled();
		drawn.release();
		expect([canvas.width, canvas.height]).toEqual([0, 0]);
	});

	it("hands an opaque page's bitmap to the canvas without painting it, and frees it on release (LESE-342)", async () => {
		const drawn = await drawImage(png(2, "IDAT"), 0.5, signal());
		const bitmap = await decode.mock.results[0].value;
		expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith("bitmaprenderer");
		expect(ctx.transferFromImageBitmap).toHaveBeenCalledWith(bitmap);
		expect(ctx.fillRect).not.toHaveBeenCalled();
		expect(drawn.sharpestAt, "an image at its own size draws no sharper").toBe(1);
		const canvas = drawn.element as HTMLCanvasElement;
		let sizeAtEmptying: number[] = [];
		ctx.transferFromImageBitmap.mockImplementation(() => {
			sizeAtEmptying = [canvas.width, canvas.height];
		});
		drawn.release();
		expect(ctx.transferFromImageBitmap).toHaveBeenLastCalledWith(null);
		expect(
			sizeAtEmptying,
			"shrunk before emptied, or it fills a page-sized blank (LESE-344)",
		).toEqual([0, 0]);
	});

	it("counts a JPEG and a PNG without alpha or a transparent colour as opaque", () => {
		expect(isOpaque(new Uint8Array([0xff, 0xd8]), "image/jpeg")).toBe(true);
		expect(isOpaque(png(2, "IDAT"), "image/png")).toBe(true);
		expect(isOpaque(png(0, "gAMA", "IDAT"), "image/png")).toBe(true);
		expect(isOpaque(png(2, "tRNS", "IDAT"), "image/png")).toBe(false);
		expect(isOpaque(png(6, "IDAT"), "image/png")).toBe(false);
		expect(isOpaque(png(3, "IDAT"), "image/png"), "a palette may hold a transparent colour").toBe(
			false,
		);
		expect(isOpaque(new Uint8Array(40), "image/webp")).toBe(false);
	});

	it("decodes only the part asked, cropped in the image's own pixels before it is resized (LESE-347)", async () => {
		const area = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
		const drawn = await drawImage(pngHeader(2400, 3600), 0.5, signal(), area);
		expect(decode.mock.calls[0].slice(1)).toEqual([
			600,
			1800,
			1200,
			900,
			{ resizeWidth: 600, resizeHeight: 450, resizeQuality: "high" },
		]);
		expect(drawn.area).toEqual(area);
		expect(drawn.scale).toBe(0.5);
		await drawImage(pngHeader(2400, 3600), 0.5, signal());
		expect(decode.mock.calls[1], "the whole page is decoded uncropped").toHaveLength(2);
	});

	it("never decodes larger than the image itself", async () => {
		await drawImage(pngHeader(800, 1200), 2, signal());
		expect(decode.mock.calls[0][1]).toBeUndefined();
	});

	it("refuses an image too large to decode before decoding it", async () => {
		await expect(drawImage(pngHeader(20_000, 20_000), 0.1, signal())).rejects.toThrow(
			"COMIC_PAGE_TOO_LARGE",
		);
		expect(decode).not.toHaveBeenCalled();
	});

	it("stops an aborted draw and closes its bitmap", async () => {
		const abort = new AbortController();
		decode.mockImplementationOnce(async () => {
			abort.abort();
			return { width: 10, height: 10, close: vi.fn() };
		});
		await expect(drawImage(pngHeader(10, 10), 1, abort.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		const bitmap = await decode.mock.results[0].value;
		expect(bitmap.close).toHaveBeenCalled();
	});
});
