import { describe, expect, it } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import type { MountedSection } from "../../layouts/layout";
import { createDecorations, type HighlightRegistry, highlightName } from "../decorations";

const text = "one two three\n\nfour five six\n\nseven eight nine";
const model = () =>
	modelOf(
		text,
		markupOf({
			blocks: [
				block("paragraph", { start: 0, end: 13 }),
				block("paragraph", { start: 15, end: 28 }),
				block("paragraph", { start: 30, end: 46 }),
			],
			chapters: [
				{ title: "a", start: 0 },
				{ title: "b", start: 15 },
				{ title: "c", start: 30 },
			],
		}),
	);

function fakeRegistry() {
	const sets = new Map<string, Set<AbstractRange>>();
	const registry: HighlightRegistry = {
		create() {
			const ranges = new Set<AbstractRange>();
			return Object.assign(ranges, { priority: 0 }) as never;
		},
		set: (name, highlight) => sets.set(name, highlight as unknown as Set<AbstractRange>),
		delete: (name) => void sets.delete(name),
	};
	const texts = (name: string) => [...(sets.get(name) ?? [])].map((r) => (r as Range).toString());
	return { registry, sets, texts };
}

function setup() {
	const renderer = new BookRenderer(model());
	document.body.append(renderer.root);
	const mount = (index: number): MountedSection => {
		const { el, textMap } = renderer.section(index);
		renderer.root.append(el);
		return { index, el, textMap };
	};
	return { renderer, mount };
}

describe("decorations", () => {
	it("registers ranges only for mounted sections, adding and removing them as sections mount and trim", () => {
		const { registry, texts } = fakeRegistry();
		const { mount } = setup();
		const decorations = createDecorations(registry);
		const [s0, s1, s2] = [mount(0), mount(1), mount(2)];
		decorations.set("highlight-yellow", [
			{ start: 1, end: 2 },
			{ start: 4, end: 7 },
		]);
		decorations.set("glossary", [{ start: 8, end: 9 }]);

		decorations.sync([s0, s1]);
		expect(texts(highlightName("highlight-yellow"))).toEqual(["two", "five six"]);
		expect(texts(highlightName("glossary"))).toEqual([]);
		expect(decorations.rangeCount(2)).toBe(0);

		decorations.sync([s1, s2]);
		expect(texts(highlightName("highlight-yellow"))).toEqual(["five six", "seven"]);
		expect(texts(highlightName("glossary"))).toEqual(["nine"]);
		expect(decorations.rangeCount(0)).toBe(0);
		expect(decorations.rangeCount()).toBe(3);

		decorations.sync([]);
		expect(decorations.rangeCount()).toBe(0);
		expect(texts(highlightName("highlight-yellow"))).toEqual([]);
	});

	it("moves the active word without touching the section DOM or rendering again", async () => {
		const { registry, texts } = fakeRegistry();
		const { renderer, mount } = setup();
		const decorations = createDecorations(registry);
		const sections = [mount(0), mount(1)];
		decorations.sync(sections);
		const renders = renderer.renderCount;
		const mutations: MutationRecord[] = [];
		const observer = new MutationObserver((records) => mutations.push(...records));
		observer.observe(renderer.root, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
		});

		decorations.setActiveWord(1);
		expect(texts(highlightName("active"))).toEqual(["two"]);
		decorations.setActiveWord(4);
		expect(texts(highlightName("active"))).toEqual(["five"]);
		decorations.setActiveWord(7);
		expect(texts(highlightName("active"))).toEqual([]);
		decorations.sync([...sections, mount(2)]);
		expect(texts(highlightName("active"))).toEqual(["eight"]);

		await Promise.resolve();
		observer.disconnect();
		expect(mutations.filter((m) => m.target !== renderer.root)).toEqual([]);
		expect(renderer.renderCount).toBe(renders + 1);
	});

	it("takes its names off the registry on dispose", () => {
		const { registry, sets } = fakeRegistry();
		const { mount } = setup();
		const decorations = createDecorations(registry);
		decorations.sync([mount(0)]);
		decorations.set("search", [{ start: 0, end: 1 }]);
		expect(sets.has("lf-search")).toBe(true);
		decorations.dispose();
		expect(sets.size).toBe(0);
	});

	it("does nothing without the Custom Highlight API", () => {
		const { mount } = setup();
		const decorations = createDecorations(null);
		decorations.sync([mount(0)]);
		decorations.set("search", [{ start: 0, end: 1 }]);
		decorations.setActiveWord(0);
		expect(decorations.rangeCount()).toBe(0);
	});
});
