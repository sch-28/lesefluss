import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, PageMarkRow } from "@/services/db/schema";
import { makeBook } from "@/test/book-fixture";
import { click, flush, type Rendered, render } from "@/test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { askForPage, useAskedPage } from "../asked-page";
import type { PageNav } from "../layout-views/pages";
import { TextDrawings } from "../text-drawings";

const mocks = vi.hoisted(() => ({
	load: vi.fn(),
	size: 1,
	setView: vi.fn(),
	info: vi.fn(),
}));
vi.mock("@/services/db/queries/page-marks", async (actual) => ({
	...(await actual<object>()),
	getPageMarksByBook: mocks.load,
}));
vi.mock("@/services/db/queries/books", async (actual) => ({
	...(await actual<object>()),
	getBook: async (id: string) => ({ id, filePath: "originals/a.pdf" }),
}));
vi.mock("@/services/originals", async (actual) => ({
	...(await actual<object>()),
	openOriginal: async () => ({ size: mocks.size }),
}));
vi.mock("@/services/reader-view", async (actual) => ({
	...(await actual<object>()),
	setReaderView: mocks.setView,
}));
vi.mock("@/components/toast", () => ({
	toast: { info: mocks.info, error: vi.fn(), dismiss: vi.fn() },
}));

const row: PageMarkRow = {
	id: "m1",
	bookId: "p",
	page: 6,
	kind: "pen",
	color: "blue",
	width: "thin",
	geom: '{"pts":[1000,3000,2000,4000]}',
	text: null,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
};
const book = makeBook({ id: "p", fileFormat: "pdf" }) as Book;

let view: Rendered | undefined;
beforeEach(() => {
	mocks.load.mockResolvedValue([row]);
	mocks.size = 1;
	mocks.setView.mockClear();
	mocks.info.mockClear();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	askForPage(null);
});

const jumpTo = vi.fn();
function Pages({ drawing }: { drawing: PageDrawing }) {
	useAskedPage("p", { jumpTo } as unknown as PageNav, drawing, null);
	return null;
}
const drawing = {
	marks: {
		loaded: Promise.resolve(true),
		marksOn: () => [{ ...row, geom: { pts: [1000, 3000, 2000, 4000] } }],
	},
	rotation: 0,
} as unknown as PageDrawing;

describe("a PDF read as text lists its pages' drawings (LESE-439.4 ac-3)", () => {
	const openList = async (close = vi.fn()) => {
		view = await render(
			<TextDrawings book={book}>
				{(drawings) => <div data-count={drawings?.drawnPageCount}>{drawings?.list(close)}</div>}
			</TextDrawings>,
		);
		await flush();
		expect(view.container.querySelector("[data-count]")?.getAttribute("data-count")).toBe("1");
		await click(view.container.querySelector('[data-testid="drawings-page"]') as HTMLElement);
		await flush();
		return close;
	};

	it("a tap shows the page view, which opens there at the drawing, once", async () => {
		const close = await openList();
		expect(close).toHaveBeenCalled();
		expect(mocks.setView).toHaveBeenCalledExactlyOnceWith("p", "pages");
		view?.unmount();
		view = await render(<Pages drawing={drawing} />);
		await flush();
		expect(jumpTo).toHaveBeenCalledExactlyOnceWith(6, 0.3);
		view.unmount();
		view = await render(<Pages drawing={drawing} />);
		await flush();
		expect(jumpTo).toHaveBeenCalledTimes(1);
	});

	it("says the original is not on this device and stays in the text", async () => {
		mocks.size = 0;
		await openList();
		expect(mocks.setView).not.toHaveBeenCalled();
		expect(mocks.info.mock.calls[0]?.[0]).toContain("not on this device");
	});
});
