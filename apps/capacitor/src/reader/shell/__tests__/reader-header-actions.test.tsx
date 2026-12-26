import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: () => {} }) }));
vi.mock("@/pages/reader/appearance-popover", () => ({
	default: (props: {
		viewRow: ReactNode;
		pageOptions: ReactNode;
		pageOrder: { summary: string; rows: ReactNode } | null;
	}) => (
		<div>
			{props.viewRow}
			{props.pageOrder && (
				<div data-appearance-row="page-order" data-summary={props.pageOrder.summary}>
					{props.pageOrder.rows}
				</div>
			)}
			{props.pageOptions}
		</div>
	),
}));
vi.mock("@/pages/reader/bookmark-ribbon", () => ({ default: () => null }));
vi.mock("../view-row", () => ({ useViewRow: () => null }));
vi.mock("../page-look-rows", () => ({ usePageLookEntry: () => null }));
vi.mock("../fit-row", () => ({
	FitRow: ({ disabled }: { disabled?: boolean }) => (
		<div data-appearance-row={disabled ? "fit-disabled" : "fit"} />
	),
}));
vi.mock("../rotation-row", () => ({ RotationRow: () => <div data-appearance-row="rotation" /> }));
vi.mock("../crop-row", () => ({ CropRow: () => <div data-appearance-row="crop-margins" /> }));
vi.mock("../page-option-rows", async (importOriginal) => ({
	...(await importOriginal<typeof import("../page-option-rows")>()),
	LayoutRow: () => <div data-appearance-row="page-layout" />,
	DirectionRow: () => <div data-appearance-row="direction" />,
}));
vi.mock("../spread-option-rows", () => ({
	SpreadRows: () => <div data-appearance-row="spreads" />,
}));

vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));
vi.mock("@/services/db/hooks", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/services/db/hooks")>();
	return {
		...actual,
		queryHooks: {
			...actual.queryHooks,
			useSettings: () => ({ data: { paginationStyle: "page" } }),
		},
	};
});

const { ReaderHeaderActions } = await import("../reader-header-actions");
const { setPageLayout } = await import("@/services/page-layout");
type HeaderProps = Parameters<typeof ReaderHeaderActions>[0];

const textPdf = {
	id: "pdf",
	fileFormat: "pdf",
	positionUnit: "word",
	filePath: "originals/pdf.pdf",
} as unknown as Book;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
});

async function rowsOf(book: Book) {
	const props = {
		book,
		isReady: true,
		words: null,
		pageBookmark: null,
		pageComment: null,
		appearance: { isOpen: true, setOpen: () => {} },
		fold: false,
	} as unknown as HeaderProps;
	view = await render(<ReaderHeaderActions {...props} />);
	return [...view.container.querySelectorAll("[data-appearance-row]")].map((row) =>
		row.getAttribute("data-appearance-row"),
	);
}

describe("Aa for a text PDF shown as Pages (LESE-352)", () => {
	it("shows Layout and Direction, as for an image PDF", async () => {
		expect(await rowsOf(textPdf)).toEqual([
			"page-layout",
			"fit",
			"direction",
			"rotation",
			"crop-margins",
		]);
	});

	it("in Double moves Direction and the spread rows into Page order, keeping five rows (LESE-284); in Scroll keeps Fit in place, disabled, and drops Direction (LESE-416.3)", async () => {
		setPageLayout(textPdf.id, "double");
		expect(await rowsOf(textPdf)).toEqual([
			"page-layout",
			"fit",
			"page-order",
			"direction",
			"spreads",
			"rotation",
			"crop-margins",
		]);
		view?.unmount();
		setPageLayout(textPdf.id, "scroll");
		expect(await rowsOf(textPdf)).toEqual([
			"page-layout",
			"fit-disabled",
			"rotation",
			"crop-margins",
		]);
	});

	it("names the book's direction on the Page order row in Double (LESE-284 d-3)", async () => {
		setPageLayout(textPdf.id, "double");
		const rtl = { ...textPdf, pageOptions: JSON.stringify({ direction: "rtl", coverAlone: true }) };
		await rowsOf(rtl as Book);
		expect(
			view?.container
				.querySelector("[data-appearance-row=page-order]")
				?.getAttribute("data-summary"),
		).toBe("Right to left");
	});
});
