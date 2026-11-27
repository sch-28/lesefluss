import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "../../../test/render";

const account = vi.hoisted(() => ({ isLoggedIn: false }));
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => account,
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSetPageOptions: () => ({ mutate: vi.fn() }) },
}));

const { DirectionRow, LayoutRow } = await import("../page-option-rows");
const { SpreadRows } = await import("../spread-option-rows");
const { FitRow } = await import("../fit-row");

const book = { id: "comic", pageOptions: null, pageOptionsUpdatedAt: 0 } as unknown as Book;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	account.isLoggedIn = false;
	localStorage.clear();
});

async function mountRows() {
	view = await render(
		<div>
			<FitRow bookId={book.id} />
			<LayoutRow bookId={book.id} />
			<DirectionRow book={book} />
			<SpreadRows book={book} />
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
	});

	it("signed in, say the book's options sync", async () => {
		account.isLoggedIn = true;
		const rows = await mountRows();
		expect(rows.querySelector("[data-appearance-row=direction]")?.textContent).toContain(
			"Direction · syncs with the book",
		);
		for (const row of ["cover-alone", "spread-offset"]) {
			expect(rows.querySelector(`[data-appearance-row=${row}]`)?.textContent).toContain(
				"Syncs with the book",
			);
		}
	});
});
