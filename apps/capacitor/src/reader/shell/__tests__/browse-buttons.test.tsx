import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { BrowseButtons, type BrowseButtonsProps } from "../browse-buttons";

const controller: BrowseButtonsProps["controller"] = {
	browseAnchor: () => ({ word: 40, offsetPx: 0 }) as never,
	back: vi.fn(),
	readFromHere: vi.fn(),
	jumpSteps: () => ({ earlier: 0, later: 0 }),
	onJumpSteps: () => () => {},
	stepJump: vi.fn(),
	unrecorded: (move) => move(),
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the browse strip's Back button", () => {
	it("marks a page's total apart, for a narrow phone to drop, and still says it whole", async () => {
		view = await render(
			<BrowseButtons controller={controller} placeOf={() => "Page 128 of 340"} />,
		);
		const back = view.getButton("Back to Page 128 of 340, the saved place");
		expect(back.textContent).toBe("Page 128 of 340");
		expect(back.querySelector(".reader-browse-strip-place-total")?.textContent).toBe(" of 340");
	});

	it("leaves a percent as it is", async () => {
		view = await render(<BrowseButtons controller={controller} placeOf={() => "42%"} />);
		const back = view.getButton("Back to 42%, the saved place");
		expect(back.querySelector(".reader-browse-strip-place-total")).toBeNull();
		expect(back.classList, "its arrow stays on a phone: LESE-432.10").toContain(
			"reader-browse-strip-back",
		);
		expect(back.querySelector("svg")).not.toBeNull();
	});
});
