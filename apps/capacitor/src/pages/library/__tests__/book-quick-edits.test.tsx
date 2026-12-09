import { wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";

const calls = vi.hoisted(() => ({ update: vi.fn(), setFinished: vi.fn(), isWide: false }));

vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("../book-edit-layout", () => ({ useIsWideLayout: () => calls.isWide }));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useUpdateBook: () => ({ mutate: calls.update }),
		useSetBookFinished: () => ({ mutate: calls.setFinished }),
	},
}));

const { RatingFact, StatusFact, showsRatingFact } = await import("../book-quick-edits");

const click = (el: Element) => act(async () => (el as HTMLElement).click());
const radio = (view: Rendered, label: string) => {
	const el = [...view.container.ownerDocument.querySelectorAll('[role="radio"]')].find(
		(r) => r.textContent?.trim() === label,
	);
	if (!el) throw new Error(`no choice ${label}`);
	return el;
};

describe("book detail quick edits", () => {
	let view: Rendered | undefined;
	beforeEach(() => {
		calls.update.mockClear();
		calls.setFinished.mockClear();
		calls.isWide = false;
	});
	afterEach(() => view?.unmount());

	it("rates in one tap, and a second tap on the full star halves it", async () => {
		view = await render(<RatingFact book={makeBook({ rating: null })} />);
		await click(view.getButton("Rate 3 stars"));
		expect(calls.update).toHaveBeenCalledWith(
			{ id: "deadbeef", values: { rating: 6 } },
			expect.anything(),
		);

		await click(view.getButton("Rate 2.5 stars"));
		expect(calls.update).toHaveBeenLastCalledWith(
			{ id: "deadbeef", values: { rating: 5 } },
			expect.anything(),
		);
	});

	it("shows empty stars only once a book is finished or dropped", () => {
		expect(showsRatingFact(makeBook({ rating: null }))).toBe(false);
		expect(showsRatingFact(makeBook({ rating: null, status: "dropped" }))).toBe(true);
		expect(showsRatingFact(makeBook({ rating: null, finishedAt: 1 }))).toBe(true);
		expect(showsRatingFact(makeBook({ rating: 4, status: "want" }))).toBe(true);
	});

	it("sets a status, and Finished goes through the stored finish", async () => {
		view = await render(<StatusFact book={makeBook({ wordPosition: wordPos(10) })} />);
		expect(view.text()).toContain("Reading");

		await click(view.getButton(/Change status/));
		await click(radio(view, "Dropped"));
		expect(calls.update).toHaveBeenCalledWith({ id: "deadbeef", values: { status: "dropped" } });

		await click(view.getButton(/Change status/));
		await click(radio(view, "Finished"));
		expect(calls.setFinished).toHaveBeenCalledWith({ id: "deadbeef", isFinished: true });
		expect(calls.update).toHaveBeenCalledTimes(1);
		expect(view.container.ownerDocument.querySelector('[role="radio"]')).toBeNull();
	});

	it("picks from a popover on a wide screen", async () => {
		calls.isWide = true;
		view = await render(<StatusFact book={makeBook()} />);
		await click(view.getButton(/Change status/));
		await click(radio(view, "Reading"));
		expect(calls.update).toHaveBeenCalledWith({ id: "deadbeef", values: { status: "reading" } });
	});

	it("re-picking Finished on a stored Finished without a finish date still writes the finish", async () => {
		view = await render(<StatusFact book={makeBook({ status: "finished", finishedAt: null })} />);
		await click(view.getButton(/Change status/));
		await click(radio(view, "Finished"));
		expect(calls.setFinished).toHaveBeenCalledWith({ id: "deadbeef", isFinished: true });
	});

	it("offers Automatic with what progress derives, and back to it clears the stored status", async () => {
		view = await render(<StatusFact book={makeBook({ status: "dropped" })} />);
		await click(view.getButton(/Change status/));
		await click(radio(view, "Automatic · Want to read"));
		expect(calls.update).toHaveBeenCalledWith({ id: "deadbeef", values: { status: null } });
	});

	it("does nothing when the current status is picked again", async () => {
		view = await render(<StatusFact book={makeBook({ status: "dropped" })} />);
		await click(view.getButton(/Change status/));
		await click(radio(view, "Dropped"));
		expect(calls.update).not.toHaveBeenCalled();
	});

	it("does nothing when Automatic is picked again", async () => {
		view = await render(<StatusFact book={makeBook()} />);
		await click(view.getButton(/Change status/));
		await click(radio(view, "Automatic · Want to read"));
		expect(calls.update).not.toHaveBeenCalled();
	});
});
