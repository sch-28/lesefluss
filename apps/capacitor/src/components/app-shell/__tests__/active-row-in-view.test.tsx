import { describe, expect, it } from "vitest";
import { render } from "../../../test/render";
import { useActiveRowInView } from "../use-active-row-in-view";

const box = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;

function List() {
	const ref = useActiveRowInView("b", 2);
	return (
		<ul
			ref={(el) => {
				if (!el) return;
				ref.current = el;
				el.getBoundingClientRect = () => box(352.67, 416.5);
				const row = el.querySelector<HTMLElement>("[data-active=true]");
				if (row) row.getBoundingClientRect = () => box(384.67, 416.67);
			}}
		>
			<li>a</li>
			<li data-active="true">b</li>
		</ul>
	);
}

describe("the active sidebar row (LESE-406)", () => {
	it("scrolls a whole pixel for a fraction cut off, since the scroll position snaps to whole pixels", async () => {
		const view = await render(<List />);
		expect(view.container.querySelector("ul")?.scrollTop).toBe(1);
		view.unmount();
	});
});
