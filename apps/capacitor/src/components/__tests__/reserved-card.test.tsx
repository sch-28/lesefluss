import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../test/render";
import { ReservedCard } from "../reserved-card";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("ReservedCard", () => {
	it("holds its place with a spinner at the 32px loading tier", async () => {
		view = await render(<ReservedCard isPending height={120} />);
		const spinner = view.container.querySelector('[data-testid="reserved-card"] svg');
		expect(spinner?.getAttribute("class")).toContain("size-8");
	});

	it("with a shape, holds the loaded card's own box hidden under the spinner (LESE-367)", async () => {
		view = await render(<ReservedCard isPending shape={<p>Loaded card text</p>} />);
		const shape = view.container.querySelector(
			'[data-testid="reserved-card"] > [aria-hidden="true"]',
		);
		expect(shape?.className).toContain("invisible");
		expect(shape?.textContent).toBe("Loaded card text");
		await view.rerender(
			<ReservedCard isPending={false} shape={<p>Loaded card text</p>}>
				<p>Real</p>
			</ReservedCard>,
		);
		expect(view.container.innerHTML).toBe("<p>Real</p>");
	});
});
