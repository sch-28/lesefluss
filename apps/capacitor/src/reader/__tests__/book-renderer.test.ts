import { describe, expect, it, vi } from "vitest";
import { BookRenderer, MAX_KEPT_SECTIONS } from "../book-renderer";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";

const text = "First section.\n\nSecond section.";
const model = () =>
	modelOf(
		text,
		markupOf({
			blocks: [
				block("paragraph", { start: 0, end: 14 }),
				block("paragraph", { start: 16, end: 31 }),
			],
			chapters: [
				{ title: "a", start: 0 },
				{ title: "b", start: 16 },
			],
		}),
	);

describe("BookRenderer", () => {
	it("renders a section once and moves its own root between containers", () => {
		const renderer = new BookRenderer(model());
		const a = document.createElement("div");
		const b = document.createElement("div");
		renderer.attach(a);
		const first = renderer.show(1).el;
		renderer.show(0);
		renderer.show(1);
		expect(renderer.renderCount).toBe(2);
		expect(renderer.root.firstChild).toBe(first);

		renderer.detach(a);
		renderer.attach(b);
		expect(b.firstChild).toBe(renderer.root);
		expect(a.childNodes).toHaveLength(0);
	});
	it("hands out sections for a layout to place, keeping only the recent few and any in the DOM", () => {
		const words = Array.from({ length: 12 }, (_, i) => `w${i}.`);
		const long = words.join("\n\n");
		let at = 0;
		const blocks = words.map((w) => {
			const b = block("paragraph", { start: at, end: at + w.length });
			at += w.length + 2;
			return b;
		});
		const renderer = new BookRenderer(modelOf(long, markupOf({ blocks }), 1));
		const count = renderer.model.sections.length;
		expect(count).toBeGreaterThan(MAX_KEPT_SECTIONS + 2);

		const placed = document.createElement("div");
		document.body.append(placed);
		placed.append(renderer.section(0).el, renderer.section(1).el);
		for (let i = 2; i < count; i++) renderer.section(i);
		const built = renderer.renderCount;
		expect(built).toBe(count);

		expect(renderer.section(0).el.isConnected).toBe(true);
		expect(renderer.section(1).el.isConnected).toBe(true);
		expect(renderer.section(count - 1)).toBe(renderer.section(count - 1));
		expect(renderer.renderCount).toBe(built);
		renderer.section(2);
		expect(renderer.renderCount).toBe(built + 1);
		placed.remove();
	});

	it("shows an image whose row landed after its section rendered, without a reopen (LESE-302.1)", async () => {
		const imageText = "Before the picture.";
		const imageModel = modelOf(
			imageText,
			markupOf({
				blocks: [block("paragraph", { start: 0, end: imageText.length })],
				imageAnchors: [
					{ at: 0, image: "art" },
					{ at: imageText.length, image: "kept" },
				],
			}),
		);
		const rows: Record<string, string> = { kept: "data:image/png;base64,AA==" };
		const loadImage = vi.fn(async (key: string) => rows[key] ?? null);
		const renderer = new BookRenderer(imageModel, { loadImage });
		renderer.attach(document.createElement("div"));
		const { el } = renderer.show(0);
		await vi.waitFor(() =>
			expect(el.querySelector("img[data-image=kept]")?.getAttribute("src")).toBeTruthy(),
		);
		const art = () => el.querySelector<HTMLImageElement>("img[data-image=art]");
		expect(art()?.getAttribute("src")).toBeNull();
		rows.art = "data:image/png;base64,AQ==";
		loadImage.mockClear();
		renderer.reloadImages(["art", "kept"]);
		await vi.waitFor(() => expect(art()?.getAttribute("src")).toBe(rows.art));
		expect(loadImage.mock.calls, "an image already shown is not asked for again").toEqual([
			["art"],
		]);
	});
});
