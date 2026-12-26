import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import { usePageColumns } from "../page-columns";

const APPEARANCE = { fontSize: 18, margin: 16 };

function Probe() {
	const { column, headerColumn } = usePageColumns(APPEARANCE, null);
	return <output data-column={column} data-header={headerColumn} />;
}

const atWindowWidth = (width: number) =>
	vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);

const columns = async () => {
	const view = await render(<Probe />);
	const out = view.container.querySelector("output");
	return { column: Number(out?.dataset.column), header: Number(out?.dataset.header) };
};

afterEach(() => vi.restoreAllMocks());

// The browse strip takes headerColumn (page-chrome), so it spans the window as the header does (M14).
describe("the page reader's chrome columns", () => {
	it("span the header and browse strip over a wide window, keeping the page column", async () => {
		atWindowWidth(1280);
		const { column, header } = await columns();
		expect(header).toBe(1280);
		expect(column).toBeLessThan(1280);
	});

	it("keep the page column for header and strip on a phone", async () => {
		atWindowWidth(390);
		const { column, header } = await columns();
		expect(header).toBe(column);
	});
});
