import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "../../../test/render";

const account = vi.hoisted(() => ({ isLoggedIn: false }));
const mutate = vi.hoisted(() => vi.fn());
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => account,
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSetPageOptions: () => ({ mutate }),
		useSettings: () => ({ data: { paginationStyle: "page" } }),
	},
}));

vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));

const { DirectionRow, LayoutRow } = await import("../page-option-rows");
const { RotationRow } = await import("../rotation-row");
const { CropRow } = await import("../crop-row");
const { SpreadRows } = await import("../spread-option-rows");
const { FitRow } = await import("../fit-row");

const book = { id: "comic", pageOptions: null, pageOptionsUpdatedAt: 0 } as unknown as Book;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	account.isLoggedIn = false;
	mutate.mockClear();
	localStorage.clear();
});

async function mountRows() {
	view = await render(
		<div>
			<FitRow bookId={book.id} />
			<LayoutRow bookId={book.id} />
			<DirectionRow book={book} />
			<SpreadRows book={book} />
			<RotationRow book={book} />
			<CropRow book={book} />
		</div>,
	);
	return view.container;
}

describe("page option labels", () => {
	it("say Fit and Layout are this book's on this device", async () => {
		const rows = await mountRows();
		expect(rows.querySelector("[data-appearance-row=fit]")?.textContent).toContain(
			"Fit · this book, on this device",
		);
		expect(rows.querySelector("[data-appearance-row=page-layout]")?.textContent).toContain(
			"Layout · this book, on this device",
		);
	});

	it("signed out, mention no sync and still explain Offset", async () => {
		const rows = await mountRows();
		expect(rows.textContent).not.toMatch(/sync/i);
		expect(rows.querySelector("[data-appearance-row=direction]")?.textContent).toContain(
			"Direction · this book",
		);
		expect(rows.querySelector("[data-appearance-row=spread-offset]")?.textContent).toContain(
			"Pairs the pages one later",
		);
		expect(rows.querySelector("[data-appearance-row=crop-margins]")?.textContent).toContain(
			"This book",
		);
	});

	it("signed in, say the book's options sync", async () => {
		account.isLoggedIn = true;
		const rows = await mountRows();
		expect(rows.querySelector("[data-appearance-row=direction]")?.textContent).toContain(
			"Direction · syncs with the book",
		);
		for (const row of ["cover-alone", "spread-offset", "crop-margins"]) {
			expect(rows.querySelector(`[data-appearance-row=${row}]`)?.textContent).toContain(
				"Syncs with the book",
			);
		}
	});
});

describe("layout switching in Aa", () => {
	it("keeps one note line and the Fit row in every layout, so no row below moves", async () => {
		const { setPageLayout } = await import("@/services/page-layout");
		const heights: (number | undefined)[] = [];
		for (const layout of ["single", "double", "scroll"] as const) {
			setPageLayout(book.id, layout);
			view = await render(
				<div>
					<LayoutRow bookId={book.id} />
					<FitRow bookId={book.id} disabled={layout === "scroll"} />
				</div>,
			);
			const note = view.container.querySelector("[data-testid=page-layout-note]");
			expect(note?.textContent, layout).toBeTruthy();
			heights.push(
				view.container.querySelector("[data-appearance-row=page-layout]")?.childElementCount,
			);
			const fit = view.container.querySelector("[data-appearance-row=fit]");
			expect(fit, layout).not.toBeNull();
			expect(fit?.querySelector("button")?.disabled, layout).toBe(layout === "scroll");
			if (layout === "scroll") expect(note?.textContent).toContain("Fit is for Single and Double");
			view.unmount();
			view = undefined;
		}
		expect(new Set(heights).size).toBe(1);
	});
});

describe("the rotation row", () => {
	it("shows an upright book upright and keeps a turn with the book, not the position", async () => {
		const rows = await mountRows();
		const row = rows.querySelector("[data-appearance-row=rotation]");
		expect(row?.textContent).toContain("Rotation · this book");
		const upright = row?.querySelector<HTMLButtonElement>('[aria-label="0°, upright"]');
		expect(upright?.getAttribute("aria-checked") ?? upright?.dataset.state).toMatch(/true|on/);
		const right = row?.querySelector<HTMLButtonElement>('[aria-label="90°, turned right"]');
		await act(async () => right?.click());
		expect(mutate).toHaveBeenCalledExactlyOnceWith({
			id: "comic",
			options: expect.objectContaining({ rotation: 90 }),
		});
	});
});

describe("the Crop margins row (LESE-284)", () => {
	it("starts off and keeps the crop with the book, not the position", async () => {
		const rows = await mountRows();
		const row = rows.querySelector("[data-appearance-row=crop-margins]");
		expect(row?.textContent).toContain("Crop margins");
		const toggle = row?.querySelector<HTMLButtonElement>('[role="switch"]');
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		await act(async () => toggle?.click());
		expect(mutate).toHaveBeenCalledExactlyOnceWith({
			id: "comic",
			options: expect.objectContaining({ cropMargins: true }),
		});
	});
});
