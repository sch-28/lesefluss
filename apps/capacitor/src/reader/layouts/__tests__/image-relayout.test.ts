import { afterEach, describe, expect, it, vi } from "vitest";
import { relayoutOnImageDecode } from "../image-relayout";

let stop: (() => void) | undefined;
afterEach(() => {
	stop?.();
	stop = undefined;
	vi.useRealTimers();
});

function decoded(
	view: HTMLElement,
	natural: { width: number; height: number },
	attrs?: [number, number],
) {
	const img = document.createElement("img");
	if (attrs) [img.width, img.height] = attrs;
	view.append(img);
	Object.defineProperty(img, "naturalWidth", { value: natural.width });
	Object.defineProperty(img, "naturalHeight", { value: natural.height });
	img.dispatchEvent(new Event("load"));
}

describe("relayoutOnImageDecode", () => {
	it("lays out again when an image of unknown size decodes, which leaves its placeholder box (LESE-359)", async () => {
		vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
		const view = document.createElement("div");
		const relayout = vi.fn();
		stop = relayoutOnImageDecode(view, relayout);
		decoded(view, { width: 300, height: 200 }, [600, 400]);
		vi.advanceTimersToNextFrame();
		expect(relayout, "same shape as its stored size").not.toHaveBeenCalled();
		decoded(view, { width: 71, height: 75 });
		vi.advanceTimersToNextFrame();
		expect(relayout).toHaveBeenCalledOnce();
	});
});
