import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import BookmarkRibbon from "../bookmark-ribbon";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("BookmarkRibbon (LESE-338)", () => {
	it("carries its name as text, which Android reads where it drops aria-label", async () => {
		for (const isOnScreen of [false, true]) {
			view = await render(
				<BookmarkRibbon isOnScreen={isOnScreen} disabled={false} onToggle={() => {}} />,
			);
			expect(view.container.querySelector("button")?.textContent).toBe("Bookmark");
			view.unmount();
		}
		view = undefined;
	});
});
