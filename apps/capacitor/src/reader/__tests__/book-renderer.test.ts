import { afterEach, describe, expect, it, vi } from "vitest";
import {
	acquireRenderer,
	BookRenderer,
	MAX_KEPT_SECTIONS,
	peekRenderer,
	RELEASE_GRACE_MS,
} from "../book-renderer";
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

afterEach(() => {
	vi.useRealTimers();
});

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
});

describe("acquireRenderer", () => {
	it("hands a remount within the grace period the same renderer, and frees it after", () => {
		vi.useFakeTimers();
		const create = vi.fn(() => new BookRenderer(model()));
		const first = acquireRenderer("k1", create);
		first.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS - 1);
		const second = acquireRenderer("k1", create);
		expect(second.renderer).toBe(first.renderer);
		expect(create).toHaveBeenCalledTimes(1);

		first.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS * 2);
		expect(peekRenderer("k1")).toBe(second.renderer);

		second.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS);
		expect(peekRenderer("k1")).toBeUndefined();
		expect(acquireRenderer("k1", create).renderer).not.toBe(first.renderer);
	});
});
