import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "@/test/render";
import { ChromeFrame } from "../chrome-frame";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const columnOf = (el: Element | null | undefined) =>
	el?.closest<HTMLElement>("[style*='--reader-column']")?.style.getPropertyValue("--reader-column");

describe("the reader's chrome frame", () => {
	it("spans the browse strip as the header, while the bars keep the page column (LESE-416.1)", async () => {
		view = await render(
			<ChromeFrame
				fullscreen={null}
				header={<header />}
				canRest
				columnPx={600}
				stripColumnPx={1280}
				bars={<div data-testid="bars" />}
				strip={<div data-testid="strip" />}
			>
				<main />
			</ChromeFrame>,
		);
		expect(columnOf(view.container.querySelector("[data-testid=strip]"))).toBe("1280px");
		expect(columnOf(view.container.querySelector("[data-testid=bars]"))).toBe("600px");
	});

	it("gives the strip the bars' column when no other is set", async () => {
		view = await render(
			<ChromeFrame
				fullscreen={null}
				header={<header />}
				canRest
				columnPx={600}
				bars={null}
				strip={<div data-testid="strip" />}
			>
				<main />
			</ChromeFrame>,
		);
		expect(columnOf(view.container.querySelector("[data-testid=strip]"))).toBe("600px");
	});
});
