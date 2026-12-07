import { describe, expect, it } from "vitest";
import { createStripMover, TRANSFORM_LIMIT_PX } from "../page-move";

function setup() {
	const clip = document.createElement("div");
	const strip = document.createElement("div");
	clip.append(strip);
	return { clip, strip, mover: createStripMover(strip, clip) };
}

describe("the page strip's movement", () => {
	it("moves a chunk within the limit by transform, animated when asked", () => {
		const { clip, strip, mover } = setup();
		mover.move(3, 10, 400, true);
		expect(clip.dataset.move).toBe("transform");
		expect(strip.style.transform).toBe("translateX(-1200px)");
		expect(strip.style.transition).toContain("transform");
		mover.move(4, 10, 400, false);
		expect(strip.style.transition).toBe("none");
	});

	it("N26: an animated turn reports how long its page slides in; an instant or scrolled move none", () => {
		const { mover } = setup();
		expect(mover.move(3, 10, 400, true)).toBeGreaterThan(0);
		expect(mover.move(4, 10, 400, false)).toBe(0);
		expect(mover.move(2, Math.ceil(TRANSFORM_LIMIT_PX / 400) + 1, 400, true)).toBe(0);
	});

	it("turns from the shown page: a transform-to-transform move never clears the transform or touches the scroll offset", () => {
		const { clip, strip, mover } = setup();
		mover.move(10, 20, 400, true);
		const seen: string[] = [];
		Object.defineProperty(clip, "scrollLeft", {
			set: () => seen.push("scrollLeft"),
			get: () => 0,
		});
		const style = strip.style;
		const setTransform = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(style), "transform");
		Object.defineProperty(style, "transform", {
			set(value: string) {
				seen.push(`transform:${value}`);
				setTransform?.set?.call(style, value);
			},
			get: () => setTransform?.get?.call(style),
		});
		mover.move(11, 20, 400, true);
		expect(seen).toEqual(["transform:translateX(-4400px)"]);
	});

	it("falls back to the clip's scroll offset past the limit, without a transform or animation", () => {
		const { clip, strip, mover } = setup();
		const pages = Math.ceil(TRANSFORM_LIMIT_PX / 400) + 1;
		mover.move(2, pages, 400, true);
		expect(clip.dataset.move).toBe("scroll");
		expect(clip.scrollLeft).toBe(800);
		expect(strip.style.transform).toBe("");
		expect(strip.style.transition).toBe("none");
		expect(strip.style.willChange).toBe("auto");
		expect(clip.style.overflow).toBe("hidden");
	});

	it("goes back to the transform, with the clip unscrollable again, for a narrower chunk", () => {
		const { clip, strip, mover } = setup();
		mover.move(2, 1000, 400, false);
		mover.move(1, 5, 400, false);
		expect(clip.dataset.move).toBe("transform");
		expect(clip.style.overflow).toBe("");
		expect(clip.scrollLeft).toBe(0);
		expect(strip.style.transform).toBe("translateX(-400px)");
		expect(strip.style.willChange).toBe("");
		expect(strip.style.transition).toBe("none");
	});

	it("moves a right-to-left section's strip the other way, by transform and by scroll (LESE-335)", () => {
		const clip = document.createElement("div");
		const strip = document.createElement("div");
		clip.append(strip);
		const mover = createStripMover(strip, clip, () => true);
		mover.move(3, 10, 400, false);
		expect(strip.style.transform).toBe("translateX(1200px)");
		const seen: number[] = [];
		Object.defineProperty(clip, "scrollLeft", { set: (v: number) => seen.push(v), get: () => 0 });
		mover.move(2, Math.ceil(TRANSFORM_LIMIT_PX / 400) + 1, 400, false);
		expect(seen.at(-1)).toBe(-800);
	});
});
