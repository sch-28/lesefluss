import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "../../../test/render";
import { DrawHint } from "../draw-hint";

const realMatchMedia = window.matchMedia;
const pointer = (fine: boolean) => {
	window.matchMedia = ((query: string) => ({
		matches: fine && query === "(pointer: fine)",
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
};

beforeEach(() => pointer(false));
afterEach(() => {
	localStorage.clear();
	window.matchMedia = realMatchMedia;
});

describe("the drawing hint (LESE-413.10)", () => {
	it("tells the first drawing how fingers draw and move, and never shows again", async () => {
		const first = await render(<DrawHint />);
		expect(first.text()).toContain("One finger draws, two fingers move and zoom");
		first.unmount();
		const second = await render(<DrawHint />);
		expect(second.container.querySelector("[data-testid=draw-hint]")).toBeNull();
	});

	it("speaks to a mouse with a mouse, and to fingers without one (LESE-416.3)", async () => {
		pointer(true);
		const view = await render(<DrawHint />);
		expect(view.text()).toContain("Drag to draw, hold Space and drag to move");
		expect(view.text()).not.toContain("finger");
	});

	it("goes on Got it", async () => {
		const view = await render(<DrawHint />);
		await act(async () => view.getButton("Got it").click());
		expect(view.container.querySelector("[data-testid=draw-hint]")).toBeNull();
	});
});
