import type { PageRotation } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { keptSpot, type PinLayerInput, pinLayerOf, shownSpot } from "../page-pins";

let view: Rendered | undefined;
afterEach(() => {
	// A placing tap swallows the next click, as the browser's own for that touch.
	document.body.click();
	view?.unmount();
	view = undefined;
});

const box = (el: Element, left: number, top: number, width: number, height: number) =>
	vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
	} as DOMRect);

async function mount(input: Partial<PinLayerInput>, pages = [0]) {
	const full: PinLayerInput = {
		pins: [],
		onOpen: vi.fn(),
		onPlace: null,
		rotation: 0,
		...input,
	};
	const host = { current: null as HTMLElement | null };
	const layer = pinLayerOf(full, host);
	if (!layer) throw new Error("no layer");
	view = await render(
		<div>
			{pages.map((index) => (
				<div key={index} className="relative" data-page={index}>
					{layer.over(index)}
				</div>
			))}
		</div>,
	);
	host.current = view.container;
	return { layer, full, container: view.container };
}

describe("a pin's spot", () => {
	it("is kept on the unturned page and shown turned with the reader's copy", () => {
		for (const rotation of [0, 90, 180, 270] as PageRotation[]) {
			const shown = shownSpot({ x: 0.2, y: 0.7 }, rotation);
			const kept = keptSpot(shown, rotation);
			expect(kept.x).toBeCloseTo(0.2);
			expect(kept.y).toBeCloseTo(0.7);
		}
		expect(shownSpot({ x: 0.2, y: 0.7 }, 90).x).toBeCloseTo(0.3);
		expect(shownSpot({ x: 0.2, y: 0.7 }, 90).y).toBeCloseTo(0.2);
	});
});

describe("the pin layer", () => {
	it("draws each pin as a named button on its page at its spot, taking no pointer", async () => {
		const { container } = await mount(
			{
				pins: [{ id: "c1", page: 1, x: 0.25, y: 0.4, count: 2, label: "Comment by Pia, 1 reply" }],
			},
			[0, 1],
		);
		const pins = container.querySelectorAll<HTMLButtonElement>("[data-page-pin]");
		expect(pins).toHaveLength(1);
		const pin = pins[0] as HTMLButtonElement;
		expect(pin.closest("[data-page]")?.getAttribute("data-page")).toBe("1");
		expect(pin.getAttribute("aria-label")).toBe("Comment by Pia, 1 reply");
		expect(pin.style.left).toBe("25%");
		expect(pin.style.top).toBe("40%");
		expect(pin.className).toContain("pointer-events-none");
	});

	it("grows a pin away from the page edge its spot is near, its pointed corner on the spot", async () => {
		const at = (x: number, y: number) => ({ id: `${x}-${y}`, page: 0, x, y, count: 1, label: "C" });
		const { container } = await mount({
			pins: [at(0.1, 0.9), at(0.97, 0.9), at(0.1, 0.02), at(0.97, 0.02)],
		});
		const classes = [...container.querySelectorAll<HTMLElement>("[data-page-pin]")].map((pin) =>
			pin.className.split(/\s+/).filter((c) => c.includes("translate") || c.endsWith("-sm")),
		);
		expect(classes).toEqual([
			["-translate-y-full", "rounded-bl-sm"],
			["-translate-y-full", "-translate-x-full", "rounded-br-sm"],
			["rounded-tl-sm"],
			["-translate-x-full", "rounded-tr-sm"],
		]);
	});

	it("opens a pin's thread on a tap near it, and leaves other taps to the view", async () => {
		const onOpen = vi.fn();
		const { layer, container } = await mount({
			onOpen,
			pins: [{ id: "c1", page: 0, x: 0.5, y: 0.5, count: 1, label: "Comment" }],
		});
		const pin = container.querySelector("[data-page-pin]") as HTMLElement;
		box(pin, 100, 100, 30, 16);
		expect(layer.tapAt({ x: 300, y: 300 })).toBe(false);
		expect(onOpen).not.toHaveBeenCalled();
		expect(layer.tapAt({ x: 110, y: 108 })).toBe(true);
		expect(onOpen).toHaveBeenCalledWith("c1");
	});

	it("gives a small pin a 44 px target around it, and a tap between two goes to the nearer", async () => {
		const onOpen = vi.fn();
		const { layer, container } = await mount({
			onOpen,
			pins: [
				{ id: "left", page: 0, x: 0.4, y: 0.5, count: 1, label: "Comment" },
				{ id: "right", page: 0, x: 0.6, y: 0.5, count: 1, label: "Comment" },
			],
		});
		const [left, right] = container.querySelectorAll("[data-page-pin]");
		box(left as Element, 100, 100, 30, 16);
		box(right as Element, 140, 100, 30, 16);
		expect((left as HTMLElement).className).toContain("py-1");
		// The 30 by 16 pin takes taps 7 px beside it and 14 px above and below: 44 by 44.
		for (const miss of [
			{ x: 92, y: 108 },
			{ x: 110, y: 85 },
			{ x: 110, y: 131 },
		]) {
			expect(layer.tapAt(miss)).toBe(false);
		}
		expect(onOpen).not.toHaveBeenCalled();
		for (const hit of [
			{ x: 93, y: 86 },
			{ x: 110, y: 130 },
		]) {
			expect(layer.tapAt(hit)).toBe(true);
		}
		expect(onOpen.mock.calls.map(([id]) => id)).toEqual(["left", "left"]);
		onOpen.mockClear();
		layer.tapAt({ x: 133, y: 108 });
		layer.tapAt({ x: 138, y: 108 });
		expect(onOpen.mock.calls.map(([id]) => id)).toEqual(["left", "right"]);
	});

	it("marks the spot a comment is being written for, on its page only", async () => {
		const { container } = await mount({ draft: { page: 1, x: 0.3, y: 0.8 } }, [0, 1]);
		const markers = container.querySelectorAll<HTMLElement>("[data-page-pin-draft]");
		expect(markers).toHaveLength(1);
		const marker = markers[0] as HTMLElement;
		expect(marker.closest("[data-page]")?.getAttribute("data-page")).toBe("1");
		expect(marker.style.left).toBe("30%");
		expect(marker.style.top).toBe("80%");
		expect(marker.className).toContain("pointer-events-none");
	});

	it("while placing, takes every tap: one on a page is the spot, one beside it turns nothing", async () => {
		const onPlace = vi.fn();
		const { layer, container } = await mount({ onPlace, rotation: 90 }, [3, 4]);
		const surfaces = container.querySelectorAll("[data-pin-surface]");
		expect(surfaces).toHaveLength(2);
		box(surfaces[0] as Element, 0, 0, 200, 400);
		box(surfaces[1] as Element, 200, 0, 200, 400);
		expect(layer.tapAt({ x: 500, y: 10 })).toBe(true);
		expect(onPlace).not.toHaveBeenCalled();
		expect(layer.tapAt({ x: 250, y: 100 })).toBe(true);
		// Shown at (0.25, 0.25) on the second page of the spread, kept unturned.
		const spot = onPlace.mock.calls[0]?.[0];
		expect(spot.page).toBe(4);
		expect(shownSpot(spot, 90).x).toBeCloseTo(0.25);
		expect(shownSpot(spot, 90).y).toBeCloseTo(0.25);
	});

	it("lets a keyboard or screen reader place on the middle of a page", async () => {
		const onPlace = vi.fn();
		const { container } = await mount({ onPlace }, [2]);
		const surface = container.querySelector<HTMLButtonElement>("[data-pin-surface]");
		expect(surface?.getAttribute("aria-label")).toBe("Comment on the middle of page 3");
		surface?.click();
		expect(onPlace).toHaveBeenCalledWith({ page: 2, x: 0.5, y: 0.5 });
	});

	it("draws no surfaces outside the mode", async () => {
		const { container } = await mount({}, [0]);
		expect(container.querySelector("[data-pin-surface]")).toBeNull();
	});
});
