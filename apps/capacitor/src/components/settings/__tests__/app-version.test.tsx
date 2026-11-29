import { afterEach, describe, expect, it } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const { AppVersionLine } = await import("../app-version");

let view: Rendered | undefined;

afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
});

describe("the app version line", () => {
	it("is a plain line: quick taps no longer unlock Labs or store anything", async () => {
		view = await render(<AppVersionLine />);
		const line = view.container.querySelector<HTMLElement>("[data-testid=app-version]");
		expect(line?.tagName).toBe("P");
		for (let i = 0; i < 10; i++) if (line) await click(line);
		expect(localStorage.length).toBe(0);
	});
});
