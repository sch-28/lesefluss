import {
	type Block,
	type BookMarkup,
	serializeBookMarkup,
	textOffset,
	WordIndex,
} from "@lesefluss/core";
import { afterEach, describe, expect, it } from "vitest";
import { type BookModel, buildBookModel, wordAtOrAfterChar } from "../../model/book-model";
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

	it("draws an image a Kindle EPUB repeats at one place once (LESE-255)", () => {
		const t = new TextBuilder();
		const first = t.add("Before.");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [block("paragraph", first)],
				imageAnchors: [
					{ at: first.start, image: "cover" },
					{ at: first.start, image: "title" },
					{ at: first.start, image: "title" },
					{ at: first.end, image: "title" },
				],
			}),
		);
		const el = renderSection(model, model.sections[0], {});
		expect(el.querySelectorAll("img")).toHaveLength(3);
	});

	it("marks line art, so the dark themes invert it (LESE-255)", () => {
		const t = new TextBuilder();
		const first = t.add("Before.");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [block("paragraph", first)],
				imageAnchors: [
					{ at: first.start, image: "art" },
					{ at: first.end, image: "photo" },
				],
			}),
		);
		const stored: Record<string, { width: number; height: number; isLineArt: boolean }> = {
			art: { width: 300, height: 200, isLineArt: true },
			photo: { width: 300, height: 200, isLineArt: false },
		};
		const el = renderSection(model, model.sections[0], { imageSize: (key) => stored[key] });
		const marked = [...el.querySelectorAll("img")].map((img) =>
			img.classList.contains("lf-image--line-art"),
		);
		expect(marked).toEqual([true, false]);
	});
});

describe("tables an older EPUB lays out with (LESE-359)", () => {
	const row = (cells: Block[]) =>
		block("tableRow", { start: cells[0].start, end: cells.at(-1)?.end ?? 0 }, { children: cells });
	const table = (rows: Block[]) =>
		block("table", { start: rows[0].start, end: rows.at(-1)?.end ?? 0 }, { children: rows });

	it("reads a title beside its picture and a one-cell box as plain blocks, and keeps a data table's grid", () => {
		const t = new TextBuilder();
		const title = t.add("The Pool of Tears");
		const pictured = t.add(" ");
		const boxed = t.add("Either the well was very deep.");
		const caption = t.add("They all crowded round it.");
		const emptyBeside = t.add(" ");
		const name = t.add("Name");
		const age = t.add("Age");
		const alice = t.add("Alice");
		const seven = t.add("7");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [
					table([row([block("tableCell", title), block("tableCell", pictured)])]),
					table([row([block("tableCell", boxed)])]),
					table([row([block("tableCell", caption), block("tableCell", emptyBeside)])]),
					table([
						row([block("tableCell", name), block("tableCell", age)]),
						row([block("tableCell", alice), block("tableCell", seven)]),
					]),
				],
				imageAnchors: [{ at: pictured.start, image: "pool" }],
			}),
		);
		const el = render(model);
		const tables = [...el.querySelectorAll("table")];
		expect(tables[0].querySelector("img")).not.toBeNull();
		expect(tables.map((table) => table.classList.contains("lf-layout-table"))).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect(renderedCanonicalText(el)).toBe(t.text);
	});

	it("keeps the grid of a table with header cells, even with a picture in it", () => {
		const t = new TextBuilder();
		const head = t.add("Plate");
		const cell = t.add("Rabbit");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [
					table([
						row([block("tableCell", head, { header: true })]),
						row([block("tableCell", cell)]),
					]),
				],
				imageAnchors: [{ at: cell.start, image: "rabbit" }],
			}),
		);
		expect(render(model).querySelector("table")?.classList.contains("lf-layout-table")).toBe(false);
	});
});

describe("an image of unknown size (LESE-359)", () => {
	it("takes its own size once decoded, so a small drop cap is never blown up", () => {
		const t = new TextBuilder();
		const first = t.add("It was the White Rabbit.");
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [block("paragraph", first)],
				imageAnchors: [
					{ at: first.start, image: "drop-cap" },
					{ at: first.end, image: "known" },
				],
			}),
		);
		const el = renderSection(model, model.sections[0], {
			imageSize: (key) => (key === "known" ? { width: 300, height: 200 } : undefined),
		});
		const [dropCap, known] = [...el.querySelectorAll<HTMLImageElement>("img")];
		expect(dropCap.hasAttribute("height")).toBe(false);
		for (const img of [dropCap, known]) {
			Object.defineProperty(img, "naturalWidth", { value: 71 });
			Object.defineProperty(img, "naturalHeight", { value: 75 });
			img.dispatchEvent(new Event("load"));
		}
		expect([dropCap.width, dropCap.height]).toEqual([71, 75]);
		expect([known.width, known.height], "a known size stays").toEqual([300, 200]);
	});
});

describe("many marks in one paragraph", () => {
	it("keeps all of 100 links and 100 footnote refs in one leaf (an index, a contents page)", () => {
		const t = new TextBuilder();
		const links = [];
		const notes = [];
		for (let i = 0; i < 100; i++) {
			if (i > 0) t.add(", ");
			links.push({ type: "link", href: `https://example.org/${i}`, ...t.add(`entry${i}`) });
			notes.push({ type: "footnoteRef", id: `n${i}`, ...t.add(`${i}`) });
		}
		const model = modelOf(
			t.text,
			markupOf({
				blocks: [block("paragraph", { start: 0, end: t.text.length })],
				marks: [...links, ...notes],
			}),
		);
		const el = render(model);
		expect(el.querySelectorAll("a.lf-link[href]")).toHaveLength(100);
		expect(el.querySelectorAll("a[data-footnote-ref]")).toHaveLength(100);
		expect(el.querySelector('a[href="https://example.org/99"]')?.textContent).toBe("entry99");
		expect(renderedCanonicalText(el)).toBe(t.text);
	});
});

describe("zero-length blocks", () => {
	const cell = (at: number) => block("tableCell", { start: at, end: at });

	it("renders blank table cells in place and a scene break with no text", () => {
		const text = "a b\nc\n\nAfter.";
		const c = text.indexOf("c");
		const table = block(
			"table",
			{ start: 0, end: c + 1 },
			{
				children: [
					block(
						"tableRow",
						{ start: 0, end: 3 },
						{
							children: [
								block("tableCell", { start: 0, end: 1 }),
								cell(2),
								block("tableCell", { start: 2, end: 3 }),
							],
						},
					),
					block(
						"tableRow",
						{ start: c, end: c + 1 },
						{ children: [cell(c), block("tableCell", { start: c, end: c + 1 }), cell(c + 1)] },
					),
				],
			},
		);
		const after = text.indexOf("After.");
		const model = modelOf(
			text,
			markupOf({
				blocks: [
					table,
					block("sceneBreak", { start: after, end: after }),
					block("paragraph", { start: after, end: text.length }),
				],
			}),
		);
		const el = render(model);
		const rows = [...el.querySelectorAll("tr")].map((tr) =>
			[...tr.children].map((td) => td.textContent),
		);
		expect(rows).toEqual([
			["a", "", "b"],
			["", "c", ""],
		]);
		const scene = el.querySelector(".lf-scene-break");
		expect(scene?.textContent).toBe("");
		expect(scene?.nextElementSibling?.textContent).toBe("After.");
		expect(renderedCanonicalText(el)).toBe(text);
	});

	it("renders a scene break at a section cut in the section after it only", () => {
		const text = "one two\n\nthree four";
		const at = text.indexOf("three");
		const blocks = [
			block("paragraph", { start: 0, end: 7 }),
			block("sceneBreak", { start: at, end: at }),
			block("paragraph", { start: at, end: text.length }),
		];
		const model = modelOf(text, markupOf({ blocks, chapters: [{ title: "Two", start: at }] }));
		expect(model.sections).toHaveLength(2);
		const [first, second] = model.sections.map((s) => renderSection(model, s));
		expect(first.querySelector(".lf-scene-break")).toBeNull();
		expect(second.querySelectorAll(".lf-scene-break")).toHaveLength(1);
	});

	it("renders a scene break at the very end of the book", () => {
		const text = "One.\n\nTwo.";
		const blocks = [
			block("paragraph", { start: 0, end: 4 }),
			block("paragraph", { start: 6, end: text.length }),
			block("sceneBreak", { start: text.length, end: text.length }),
		];
		const model = modelOf(text, markupOf({ blocks }));
		const el = render(model);
		expect(el.querySelectorAll(".lf-scene-break")).toHaveLength(1);
		expect(renderedCanonicalText(el)).toBe(text);
	});

	it("renders a scene break inside a wrapper cut into sections exactly once", () => {
		const text = "one two\n\nthree four\n\nfive six";
		const at = (part: string) => text.indexOf(part);
		const wrapper = block(
			"section",
			{ start: 0, end: text.length },
			{
				children: [
					block("paragraph", { start: 0, end: 7 }),
					block("paragraph", { start: at("three"), end: at("four") + 4 }),
					block("sceneBreak", { start: at("five"), end: at("five") }),
					block("paragraph", { start: at("five"), end: text.length }),
				],
			},
		);
		const model = modelOf(text, markupOf({ blocks: [wrapper] }), 2);
		expect(model.sections.length).toBeGreaterThan(1);
		const rendered = model.sections.map((s) => renderSection(model, s));
		const breaks = rendered.map((el) => el.querySelectorAll(".lf-scene-break").length);
		expect(breaks.reduce((a, b) => a + b, 0)).toBe(1);
		expect(rendered.map((el) => renderedCanonicalText(el)).join("")).toBe(text);
	});
});

describe("an old importer's `# ` marker in text between blocks", () => {
	it("hides the marker and styles the heading when uncovered text precedes it", () => {
		const text = "Some text.\n\n# Heading\n\nBody.";
		const at = (part: string) => ({
			start: textOffset(text.indexOf(part)),
			end: textOffset(text.indexOf(part) + part.length),
		});
		const markup = {
			formatVersion: 1,
			blocks: [{ kind: "paragraph", ...at("Body.") }],
			marks: [],
			headings: [{ ...at("Heading"), level: 1 }],
			chapters: [],
			imageAnchors: [],
			pageBreaks: [],
		} as unknown as BookMarkup;
		const model = buildBookModel(text, serializeBookMarkup(markup), WordIndex.build(text));
		const el = render(model);
		assertRenderInvariant(el, text, model.sections[0]);
		expect(el.querySelector("h1")?.textContent).toBe("Heading");
		const visible = el.cloneNode(true) as Element;
		for (const hidden of visible.querySelectorAll(".lf-alt-hidden")) hidden.remove();
		expect(visible.textContent).not.toContain("#");
	});
});
