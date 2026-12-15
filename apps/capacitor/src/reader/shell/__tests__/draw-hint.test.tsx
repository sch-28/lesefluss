import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "../../../test/render";
import { DrawHint } from "../draw-hint";

afterEach(() => localStorage.clear());

describe("the drawing hint (LESE-413.10)", () => {
	it("tells the first drawing how fingers draw and move, and never shows again", async () => {
		const first = await render(<DrawHint />);
		expect(first.text()).toContain("One finger draws, two fingers move and zoom");
		first.unmount();
		const second = await render(<DrawHint />);
		expect(second.container.querySelector("[data-testid=draw-hint]")).toBeNull();
	});

	it("goes on Got it", async () => {
		const view = await render(<DrawHint />);
		await act(async () => view.getButton("Got it").click());
		expect(view.container.querySelector("[data-testid=draw-hint]")).toBeNull();
	});
});
