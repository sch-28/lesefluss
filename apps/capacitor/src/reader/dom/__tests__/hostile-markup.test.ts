import { type BookMarkup, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildBookModel } from "../../model/book-model";
import { renderedCanonicalText } from "../render-invariant";
import { renderSection } from "../render-section";
import { isOwnImageUrl, safeHref } from "../safe-values";
import { block, hostileBook, markupOf, modelOf, payload } from "./fixture";

declare global {
	interface Window {
		__pwned?: number;
	}
}

const images: Record<string, string> = {
	"evil-js": "javascript:alert(1)",
	"evil-remote": "https://tracker.example/pixel.png",
	"evil-svg-html": "data:text/html;base64,PHNjcmlwdD4=",
	ok: "data:image/png;base64,iVBORw0KGgo=",
};
const loadImage = async (key: string) => images[key] ?? null;

let mounted: HTMLElement | null = null;
afterEach(() => {
	mounted?.remove();
	mounted = null;
	delete window.__pwned;
});

async function renderMounted(text: string, markup: BookMarkup, raw: boolean) {
	const model = raw
		? modelOf(text, markup)
		: buildBookModel(text, JSON.stringify(markup), WordIndex.build(text));
	const el = renderSection(model, model.sections[0], { loadImage });
	document.body.append(el);
	mounted = el;
	await new Promise((r) => setTimeout(r, 20));
	return { el, model };
}

function expectInert(el: HTMLElement) {
	expect(
		el.querySelectorAll("script, iframe, object, embed, foreignObject, style, link"),
	).toHaveLength(0);
	for (const node of el.querySelectorAll("*")) {
		for (const attr of node.attributes) {
			expect(attr.name.startsWith("on"), `${node.localName}[${attr.name}]`).toBe(false);
			expect(attr.value.toLowerCase()).not.toMatch(/javascript:|vbscript:|data:text/);
		}
		const style = (node as HTMLElement).style;
		if (style) expect(style.cssText).not.toMatch(/url\(|expression/);
	}
	for (const a of el.querySelectorAll("a[href]"))
		expect(a.getAttribute("href")).toMatch(/^https?:/);
	for (const img of el.querySelectorAll("img"))
		if (img.hasAttribute("src")) expect(isOwnImageUrl(img.getAttribute("src") ?? "")).toBe(true);
	expect(window.__pwned).toBeUndefined();
}

// happy-dom runs no scripts or inline handlers, so the structural checks carry
// the proof here; the Chrome pass runs the same book in a real engine.
describe("hostile markup", () => {
	for (const raw of [true, false]) {
		it(`renders as inert text ${raw ? "when passed unparsed" : "after the codec parses it"}`, async () => {
			const { text, markup } = hostileBook();
			const { el, model } = await renderMounted(text, markup, raw);
			expectInert(el);
			expect(renderedCanonicalText(el)).toBe(model.text);
			// The book's markup-looking text is text, not elements.
			expect(el.textContent).toContain(`<script>${payload}</script>`);
			expect(el.querySelectorAll("img")).toHaveLength(4);
			expect([...el.querySelectorAll("img[src]")].map((i) => i.getAttribute("src"))).toEqual([
				images.ok,
			]);
			for (const node of el.querySelectorAll("*")) {
				for (const type of ["click", "mouseover", "load", "error"])
					node.dispatchEvent(new Event(type, { bubbles: true }));
			}
			expect(window.__pwned).toBeUndefined();
		});
	}

	it("bounds the DOM a staircase of overlapping marks builds", () => {
		const text = "w ".repeat(5000);
		const marks = Array.from({ length: 5000 }, (_, i) => ({
			type: i % 2 ? "em" : "math",
			start: i * 2,
			end: i * 2 + 4000,
			math: { tag: "math", children: [{ tag: "mi", children: ["x"] }] },
		}));
		const model = modelOf(text, markupOf({ marks }));
		const el = renderSection(model, model.sections[0]);
		expect(renderedCanonicalText(el)).toBe(text);
		expect(el.querySelectorAll("*").length).toBeLessThan(20_000);
		expect(maxDepth(el)).toBeLessThan(40);
		expect(el.querySelectorAll("math").length).toBeLessThanOrEqual(64);
	});

	it("renders blocks nested past the codec's depth cap without overflowing", () => {
		const text = "deep text";
		let nested = block("paragraph", { start: 0, end: text.length });
		for (let i = 0; i < 20_000; i++)
			nested = block("quote", { start: 0, end: text.length }, { children: [nested] });
		const model = modelOf(text, markupOf({ blocks: [nested] }));
		const el = renderSection(model, model.sections[0]);
		expect(renderedCanonicalText(el)).toBe(text);
		expect(maxDepth(el)).toBeLessThan(40);
	});

	it("drops headings whose level is not 1 to 6", () => {
		const text = "one two three four";
		const headings = [
			{ start: 0, end: 3, level: "1 lf-evil" },
			{ start: 4, end: 7, level: 1.5 },
			{ start: 8, end: 13, level: 7 },
			{ start: 14, end: 18, level: 2 },
		];
		const marks = [{ type: "em", start: 0, end: 18 }];
		const model = modelOf(text, markupOf({ headings, marks }));
		const el = renderSection(model, model.sections[0]);
		expect(renderedCanonicalText(el)).toBe(text);
		expect(el.querySelector(".lf-evil")).toBeNull();
		const levels = [...el.querySelectorAll("[aria-level]")].map((n) =>
			n.getAttribute("aria-level"),
		);
		expect(levels).toEqual(["2"]);
	});

	it("keeps math alt text visible where the formula itself is not rendered", () => {
		const text = "aa bb cc. dd ee ff.";
		const math = { tag: "math", children: [{ tag: "mi", children: ["x"] }] };
		const model = modelOf(
			text,
			markupOf({
				blocks: [
					block("paragraph", { start: 0, end: 9 }),
					block("paragraph", { start: 10, end: 19 }),
				],
				marks: [{ type: "math", start: 3, end: 14, math }],
			}),
			3,
		);
		expect(model.sections.length).toBeGreaterThan(1);
		const [first, second] = model.sections.map((s) => renderSection(model, s));
		expect(first.querySelectorAll("math")).toHaveLength(1);
		expect(second.querySelectorAll("math")).toHaveLength(0);
		expect(second.querySelector(".lf-math-alt.lf-alt-hidden")).toBeNull();
		expect(second.querySelector(".lf-math-alt")?.textContent).toBe("dd e");
	});

	it("loads each image key once per section", async () => {
		const text = "x ".repeat(200);
		const imageAnchors = Array.from({ length: 200 }, (_, i) => ({ at: i * 2, image: "ok" }));
		const model = modelOf(text, markupOf({ imageAnchors }));
		const keys: string[] = [];
		const el = renderSection(model, model.sections[0], {
			loadImage: async (key) => {
				keys.push(key);
				return images[key] ?? null;
			},
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(keys).toEqual(["ok"]);
		expect(el.querySelectorAll(`img[src="${images.ok}"]`)).toHaveLength(200);
	});

	it("keeps only http(s) links", () => {
		expect(safeHref("https://example.org/x")).toBe("https://example.org/x");
		expect(safeHref("http://example.org")).toBe("http://example.org/");
		for (const bad of [
			"javascript:alert(1)",
			" javascript:x",
			"JAVASCRIPT:x",
			"data:text/html,x",
			"//x.org",
			"/rel",
			42,
		])
			expect(safeHref(bad)).toBeNull();
	});
});

function maxDepth(el: Element): number {
	let deepest = 0;
	for (const child of el.children) deepest = Math.max(deepest, maxDepth(child));
	return deepest + 1;
}
