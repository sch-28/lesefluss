import { DEFAULT_PAGE_OPTIONS } from "@lesefluss/core";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "@/test/render";
import type { PageRenderer } from "../../pages/page-renderer";
import { createPageZoom } from "../../pages/page-zoom-store";
import type { StripView } from "../layout-views/strip";

const opened = vi.fn();
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));
vi.mock("@/hooks/use-appearance-settings", () => ({ useAppearanceSettings: () => ({}) }));
vi.mock("@/services/page-fit", () => ({ usePageFit: () => "width" }));
vi.mock("../use-page-look", () => ({ usePageLook: () => null }));
vi.mock("../../pages/page-strip", () => ({
	PageStrip: ({ startPage }: { startPage: number }) => {
		useEffect(() => opened(startPage), [startPage]);
		return null;
	},
}));
const { FileView } = await import("../file-view");

const renderer = { pageCount: 9 } as PageRenderer;
const view = {
	mount: vi.fn(),
	step: vi.fn(),
	refit: vi.fn(),
	cue: vi.fn(),
} as unknown as StripView;
const bookCropped = (cropMargins: boolean) =>
	({ id: "scan", pageOptions: JSON.stringify({ ...DEFAULT_PAGE_OPTIONS, cropMargins }) }) as Book;

let shown: Rendered | undefined;
afterEach(() => {
	shown?.unmount();
	shown = undefined;
});

describe("a page book's strip", () => {
	it("opens again at the shown page once Crop margins turns on or off, not on other renders (LESE-284)", async () => {
		const zoom = createPageZoom();
		const at = (book: Book, page: number) => (
			<FileView
				book={book}
				renderer={renderer}
				rotation={0}
				view={view}
				page={page}
				zoom={zoom}
				direction="ltr"
				spreads={null}
				onPlan={() => {}}
			/>
		);
		shown = await render(at(bookCropped(false), 4));
		await shown.rerender(at(bookCropped(false), 4));
		expect(opened).toHaveBeenCalledTimes(1);
		await shown.rerender(at(bookCropped(true), 6));
		await shown.rerender(at(bookCropped(false), 6));
		expect(opened.mock.calls.map(([page]) => page)).toEqual([4, 6, 6]);
	});
});
