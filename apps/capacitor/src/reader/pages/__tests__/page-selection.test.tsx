import { act, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";
import { type PageSelectInput, usePageSelect } from "../page-selection";
import type { PageText } from "../page-text";
import { PagesFreeContext } from "../pages-free";

vi.mock("../page-text-layer", () => ({ wordAt: () => ({ page: 0, word: 3 }), wordNear: () => 3 }));
vi.mock("../page-highlights", () => ({ usePageHighlights: () => null }));
vi.mock("../page-selection-bar", () => ({ PageSelectionBar: () => <i data-testid="bar" /> }));

const text = {} as PageText;
let input: PageSelectInput | null = null;
function View() {
	const select = usePageSelect(text, useRef(null), false);
	input = select.input;
	return select.bar;
}
const ui = (isFree: boolean) => (
	<PagesFreeContext.Provider value={isFree}>
		<View />
	</PagesFreeContext.Provider>
);

describe("a page's selection", () => {
	it("ends when a sheet opens over the pages, and does not come back with the pages (LESE-440)", async () => {
		const view = await render(ui(true));
		const bar = () => view.container.querySelector("[data-testid=bar]");
		await act(async () => void input?.begin({ x: 1, y: 1 }));
		expect(bar()).not.toBeNull();
		await view.rerender(ui(false));
		expect(bar()).toBeNull();
		await view.rerender(ui(true));
		expect(bar()).toBeNull();
	});
});
