import { afterEach, describe, expect, it } from "vitest";
import { type BookModel, wordAtOrAfterChar } from "../../model/book-model";
import { assertRenderInvariant, renderedCanonicalText } from "../render-invariant";
import { renderSection } from "../render-section";
import { SectionTextMap } from "../word-ranges";
import { block, everythingBook, markupOf, modelOf, TextBuilder } from "./fixture";

let mounted: HTMLElement[] = [];
afterEach(() => {
	for (const el of mounted) el.remove();
	mounted = [];
});

function render(model: BookModel, index = 0, loadImage?: (key: string) => Promise<string | null>) {
	const el = renderSection(model, model.sections[index], { loadImage });
	document.body.append(el);
	mounted.push(el);
	return el;
}

describe("renderSection", () => {
	it("renders every block kind and mark type with the DOM text equal to the canonical slice", () => {
		const model = everythingBook();
		expect(model.sections).toHaveLength(1);
		const el = render(model);
		expect(renderedCanonicalText(el)).toBe(model.text);
		expect(() => assertRenderInvariant(el, model.text, model.sections[0])).not.toThrow();

		expect(el.querySelector("h2")?.textContent).toBe("Chapter One");
		expect(el.querySelector("em")?.textContent).toBe("dark");
		expect(el.querySelectorAll("strong")).toHaveLength(2);
		for (const tag of [
			"sup",
			"sub",
			"s",
			"code",
			"blockquote",
			"dl",
			"dt",
			"dd",
			"aside",
			"pre",
			"figure",
			"figcaption",
		])
			expect(el.querySelector(tag), tag).not.toBeNull();
		expect(el.querySelector(".lf-small-caps")?.textContent).toBe("1st");
		expect(el.querySelector(".lf-tcy")?.textContent).toBe("TATE");
		expect(el.querySelector("span[lang=he][dir=rtl]")?.textContent).toBe("עברית");
		expect(el.querySelector("a[href]")?.getAttribute("href")).toBe("https://example.org/a");
		expect(el.querySelector("a[data-target]")?.textContent).toBe("jump");
		expect(el.querySelector("a[data-footnote-ref=n1]")?.textContent).toBe("note1");
		expect(el.querySelector("ruby rt[data-nc]")?.textContent).toBe("かんじ");

		const ol = el.querySelector("ol");
		expect(ol?.getAttribute("start")).toBe("3");
		expect(ol?.querySelector("li")?.style.listStyleType).toContain("★");
		expect(ol?.querySelector("li ul li")?.textContent).toBe("Nested item");
		expect(
			[...el.querySelectorAll(".lf-verse .lf-line")].map((l) => l.getAttribute("data-indent")),
		).toEqual(["1", "2", "3"]);
		expect(el.querySelector(".lf-drama-speaker")?.textContent).toBe("HAMLET.");
		expect(el.querySelector(".lf-drama-direction")).not.toBeNull();
		expect((el.querySelector(".lf-epigraph") as HTMLElement).style.textAlign).toBe("right");

		const table = el.querySelector("table");
		expect(table?.querySelector("caption")?.textContent).toBe("Table 1");
		expect(table?.querySelectorAll("th")).toHaveLength(2);
		expect(table?.querySelector("td")?.colSpan).toBe(2);

		const mathBlock = el.querySelector(".lf-math");
		const mathEl = mathBlock?.querySelector("math");
		expect(mathEl?.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
		expect(mathEl?.hasAttribute("data-nc")).toBe(true);
		expect(mathBlock?.querySelector(".lf-math-alt")?.textContent).toBe("x squared");
		expect(el.querySelector(".lf-math-inline math")).not.toBeNull();

		const img = el.querySelector("figure img") as HTMLImageElement;
		expect(img.hasAttribute("data-nc")).toBe(true);
		expect([img.width, img.height, img.alt]).toEqual([640, 480, "Map"]);
		expect(el.querySelector("p.lf-gap img")).not.toBeNull();

		expect(
			el.querySelector(".lf-footnote[data-footnote-id=n1] .lf-footnote-label[data-nc]")
				?.textContent,
		).toBe("1.");
		expect(el.querySelector("[dir=rtl][lang=ar]")?.textContent).toBe("مرحبا بالعالم");
		expect(el.querySelector("p.lf-gap")?.textContent).toBe("Loose text between blocks.");
	});

	it("exposes headings, lists, tables and links to a screen reader (LESE-92.10)", () => {
		const el = render(everythingBook());
		expect(el.querySelector("h2")?.textContent).toBe("Chapter One");
		for (const heading of el.querySelectorAll("[role=heading]"))
			expect(heading.getAttribute("aria-level")).toMatch(/^[1-6]$/);
		for (const li of el.querySelectorAll("li"))
			expect(li.parentElement?.tagName).toMatch(/^[OU]L$/);
		const table = el.querySelector("table");
		expect(table?.querySelector("caption")).not.toBeNull();
		for (const cell of el.querySelectorAll("th, td"))
			expect(cell.parentElement?.tagName).toBe("TR");
		const links = [...el.querySelectorAll("a")];
		expect(links.length).toBeGreaterThanOrEqual(3);
		for (const a of links) {
			const reachable =
				a.hasAttribute("href") || (a.getAttribute("role") === "link" && a.tabIndex === 0);
			expect(reachable, a.outerHTML).toBe(true);
		}
		for (const alt of el.querySelectorAll(".lf-math-alt, .lf-alt-hidden"))
			expect(alt.getAttribute("aria-hidden"), "a hidden alt text is not read twice").toBe("true");
		expect((el.querySelector("figure img") as HTMLImageElement).alt).toBe("Map");
	});

	it("renders an unknown block as a paragraph and ignores an unknown mark", () => {
		const el = render(everythingBook());
		const marquee = [...el.querySelectorAll("p")].find(
			(p) => p.textContent === "Scrolling marquee.",
		);
		expect(marquee).toBeDefined();
		expect(el.querySelector("marquee, blink")).toBeNull();
		expect(el.textContent).toContain("link here jump");
	});

	it("stamps every block with its first word and character offset", () => {
		const model = everythingBook();
		const el = render(model);
		const blocks = [...el.querySelectorAll<HTMLElement>("[data-c]")];
		expect(blocks.length).toBeGreaterThan(30);
		for (const b of blocks) {
			const c = Number(b.dataset.c);
			const own = renderedCanonicalText(b);
			expect(model.text.startsWith(own, c), `${b.localName} at ${c}`).toBe(true);
			expect(Number(b.dataset.w)).toBe(wordAtOrAfterChar(model.wordChars, c));
		}
		expect(new Set(blocks.map((b) => b.dataset.c)).size).toBeGreaterThan(blocks.length / 2);
		expect(el.querySelectorAll("*").length).toBeLessThan(model.wordChars.length);
		expect(blocks.filter((b) => b.closest("[data-nc]"))).toEqual([]);
	});

	it("finds every word through text offsets and Ranges", () => {
		const model = everythingBook();
		const section = model.sections[0];
		const el = render(model);
		const map = new SectionTextMap(model, section, el);
		for (let w = section.startWord; w < section.endWord; w++) {
			const range = map.wordRange(w);
			expect(range, `word ${w}`).not.toBeNull();
			expect(map.charAt(range?.startContainer as Node, range?.startOffset ?? -1)).toBe(
				model.wordChars[w],
			);
			expect(map.wordAt(range?.startContainer as Node, range?.startOffset ?? -1)).toBe(w);
		}
		const stormy = model.text.indexOf("stormy");
		const word = [...model.wordChars].indexOf(stormy);
		expect(map.wordRange(word)?.toString()).toBe("stormy");
	});

	it("ends a word where the tokenizer starts the next one, as at an em dash", () => {
		const text = "said foo—bar  baz";
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
		);
		const el = render(model);
		const map = new SectionTextMap(model, model.sections[0], el);
		const words = [...model.wordChars].map((_, w) => map.wordRange(w)?.toString());
		expect(words.join("|")).toBe("said|foo|—|bar|baz");
		const node = el.querySelector("p")?.firstChild as Node;
		expect(map.wordAt(node, text.indexOf("ar"))).toBe(3);
		expect(map.wordAt(node, text.indexOf("bar") + 3)).toBe(4);
		expect(map.wordAt(node, 2)).toBe(0);
	});

	it("clamps overlapping sibling blocks so each character renders once", () => {
		const t = new TextBuilder();
		const a = t.add("Alpha beta");
		const b = t.add(" gamma delta");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [block("paragraph", { start: a.start, end: a.end + 3 }), block("paragraph", b)],
			}),
		);
		const el = render(model);
		expect(renderedCanonicalText(el)).toBe(t.text);
	});

	it("renders each section of a long book as its own slice", () => {
		const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} has some words in it.`);
		const text = paragraphs.join("\n\n");
		const blocks = [];
		let at = 0;
		for (const p of paragraphs) {
			blocks.push(block("paragraph", { start: at, end: at + p.length }));
			at += p.length + 2;
		}
		const model = modelOf(text, markupOf({ blocks }), 50);
		expect(model.sections.length).toBeGreaterThan(3);
		for (const section of model.sections) {
			const el = render(model, section.index);
			expect(renderedCanonicalText(el)).toBe(text.slice(section.start, section.end));
		}
	});

	it("throws from the dev assertion when the DOM text drifts from the canonical slice", () => {
		const model = everythingBook();
		const el = render(model);
		el.querySelector("em")?.append(document.createTextNode("!"));
		expect(() => assertRenderInvariant(el, model.text, model.sections[0])).toThrow(
			/Render invariant broken/,
		);
	});

	it("sizes an image from its stored size when the markup has none, and the markup's own size wins", () => {
		const t = new TextBuilder();
		const first = t.add("Before.");
		t.add("\n\n");
		const fig = t.add("Caption");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [
					block("paragraph", first),
					block("figure", fig, { width: 640, height: 480, children: [block("caption", fig)] }),
				],
				imageAnchors: [
					{ at: first.start, image: "loose" },
					{ at: fig.start, image: "sized" },
					{ at: first.end, image: "unknown" },
				],
			}),
		);
		const sizes: Record<string, { width: number; height: number }> = {
			loose: { width: 300, height: 200 },
			sized: { width: 10, height: 10 },
		};
		const el = renderSection(model, model.sections[0], { imageSize: (key) => sizes[key] });
		const [loose, unknown, sized] = [...el.querySelectorAll<HTMLImageElement>("img")].map((img) => [
			img.getAttribute("width"),
			img.getAttribute("height"),
		]);
		expect(loose).toEqual(["300", "200"]);
		expect(unknown).toEqual([null, null]);
		expect(sized).toEqual(["640", "480"]);
	});
});
