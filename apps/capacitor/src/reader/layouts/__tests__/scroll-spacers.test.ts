import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Section } from "../../model/book-model";
import type { MountedSection } from "../layout";
import { createReserve } from "../scroll-spacers";

const MARGIN = 10;

/**
 * Stacks the flow's children like block layout: sections carry a margin that collapses with
 * the next section's, and through a reserve of no height, but not across one with height.
 */
function stackedTop(flow: HTMLElement, target: Element): number {
	let at = 0;
	let pending = 0;
	for (const child of flow.children as HTMLCollectionOf<HTMLElement>) {
		if (child.classList.contains("lf-spacer")) {
			const height = Number.parseFloat(child.style.height) || 0;
			if (height === 0) continue;
			at += pending;
			pending = 0;
			if (child === target) return at;
			at += height;
		} else {
			at += Math.max(pending, MARGIN);
			if (child === target) return at;
			at += Number(child.dataset.h);
			pending = MARGIN;
		}
	}
	return Number.NaN;
}

let flow: HTMLElement;
beforeEach(() => {
	flow = document.createElement("div");
	document.body.append(flow);
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
		const top = stackedTop(flow, this);
		const height = Number((this as HTMLElement).dataset.h ?? 0);
		return { top, bottom: top + height, height } as DOMRect;
	});
});
afterEach(() => {
	flow.remove();
	vi.restoreAllMocks();
});

const section = (index: number, h: number): MountedSection => {
	const el = document.createElement("div");
	el.dataset.h = String(h);
	return { index, el, textMap: undefined as never };
};
const modelSection = (index: number, startWord: number, endWord: number) =>
	({ index, startWord, endWord }) as Section;
const topOf = (s: MountedSection) => s.el.getBoundingClientRect().top;

/** Sections 3, 4 and 5 mounted under an empty reserve. */
function mountThree() {
	const reserve = createReserve(document, flow);
	const sections = [section(3, 400), section(4, 300), section(5, 500)];
	flow.append(...sections.map((s) => s.el));
	reserve.clear();
	flow.prepend(reserve.el);
	return { reserve, sections };
}

describe("the scroll layout's reserve above the mounted text (LESE-381, LESE-383)", () => {
	it("holds a section as its room, margins included, and the text after it stays put", () => {
		const { reserve, sections } = mountThree();
		const before = topOf(sections[1]);
		reserve.hold(sections[0], sections[1]);
		expect(sections[0].el.isConnected).toBe(false);
		expect(topOf(sections[1])).toBe(before);
		// The margin above the next section now stands below the box.
		expect(reserve.height()).toBe(before - MARGIN);
	});

	it("restores a held section out of its room without moving the text after it", () => {
		const { reserve, sections } = mountThree();
		const before = topOf(sections[1]);
		reserve.hold(sections[0], sections[1]);
		expect(reserve.restore(sections[0], sections[1])).toBe(0);
		expect(topOf(sections[1])).toBe(before);
		expect(reserve.height()).toBe(0);
	});

	it("takes a rebuilt section of another height out of the room, so no scroll write is needed", () => {
		const { reserve, sections } = mountThree();
		reserve.hold(sections[0], sections[1]);
		reserve.hold(sections[1], sections[2]);
		const before = topOf(sections[2]);
		const room = reserve.height();
		expect(reserve.restore(section(4, 360), sections[2])).toBe(0);
		expect(topOf(sections[2])).toBe(before);
		expect(reserve.height()).toBe(room - 370);
	});

	it("reports how far the text moved when the room runs out", () => {
		const { reserve, sections } = mountThree();
		reserve.hold(sections[0], sections[1]);
		const before = topOf(sections[1]);
		const moved = reserve.restore(section(3, 900), sections[1]);
		expect(reserve.height()).toBe(0);
		expect(moved).toBe(500);
		expect(topOf(sections[1]) - before).toBe(moved);
	});

	it("at rest makes room above a section deep in the book, once none is left", () => {
		const { reserve, sections } = mountThree();
		const before = topOf(sections[0]);
		const moved = reserve.fit(modelSection(3, 300, 400), sections[0]);
		expect(reserve.height()).toBe(1500);
		expect(topOf(sections[0]) - before).toBe(moved);
		expect(moved).toBeGreaterThan(0);
		expect(reserve.fit(modelSection(3, 300, 400), sections[0])).toBe(0);
	});

	it("leaves no room above the book's first section", () => {
		const reserve = createReserve(document, flow);
		const first = section(0, 400);
		flow.append(first.el);
		reserve.fit(modelSection(1, 100, 200), first);
		const before = topOf(first);
		const moved = reserve.fit(modelSection(0, 0, 100), first);
		expect(reserve.height()).toBe(0);
		expect(moved).toBe(topOf(first) - before);
		expect(moved).toBeLessThan(0);
	});

	it("makes no room from a section too short to tell a height per word", () => {
		const reserve = createReserve(document, flow);
		const cover = section(2, 800);
		flow.append(cover.el);
		expect(reserve.fit(modelSection(2, 50, 52), cover)).toBe(0);
		expect(reserve.height()).toBe(0);
	});
});
