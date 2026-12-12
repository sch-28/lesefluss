import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { makeBook } from "@/test/book-fixture";
import { flush, render } from "@/test/render";

const updateBook = vi.fn();
vi.mock("@/services/db/queries", () => ({ queries: { updateBook } }));
vi.mock("@/pages/reader/position-write", () => ({ requestSyncPush: vi.fn() }));
const toastError = vi.fn();
vi.mock("@/components/toast", () => ({ toast: { error: toastError } }));

const { useBookEndEdits } = await import("../book-end-edits");
const { EndRating } = await import("../book-end-rating");

const finishOf = (isFinished: boolean) => ({ isFinished, set: vi.fn(), byReading: vi.fn() });

/** The edits outlive the card, as in the reader: the card mounts and unmounts under them. */
function Harness({ book, finish }: { book: Book; finish: ReturnType<typeof finishOf> }) {
	const edits = useBookEndEdits(book, finish);
	const [isShown, setShown] = useState(true);
	return (
		<>
			<button type="button" onClick={() => setShown((shown) => !shown)}>
				toggle
			</button>
			{isShown && <EndRating edits={edits} />}
		</>
	);
}

beforeEach(() => {
	updateBook.mockReset().mockResolvedValue(undefined);
	toastError.mockReset();
});

describe("the end card's rating", () => {
	it("saves, then finishes an unfinished book", async () => {
		const finish = finishOf(false);
		const view = await render(<Harness book={makeBook({ rating: null })} finish={finish} />);
		expect(view.text()).toContain("How was it?");
		await act(async () => view.getButton("Rate 4 stars").click());
		await flush();
		expect(updateBook).toHaveBeenCalledWith(expect.any(String), { rating: 8 });
		expect(finish.set).toHaveBeenCalledWith(true);
		expect(view.text()).toContain("Your rating");
	});

	it("leaves a finished book's finish alone", async () => {
		const finish = finishOf(true);
		const view = await render(<Harness book={makeBook({ rating: 6 })} finish={finish} />);
		await act(async () => view.getButton("Rate 5 stars").click());
		await flush();
		expect(finish.set).not.toHaveBeenCalled();
		expect(updateBook).toHaveBeenCalledWith(expect.any(String), { rating: 10 });
	});

	it("a quick second tap reads the first: a full star halves", async () => {
		const view = await render(
			<Harness book={makeBook({ rating: null })} finish={finishOf(true)} />,
		);
		await act(async () => view.getButton("Rate 3 stars").click());
		await act(async () => view.getButton("Rate 2.5 stars").click());
		expect(updateBook).toHaveBeenLastCalledWith(expect.any(String), { rating: 5 });
	});

	it("keeps the rating across the card's remount, though the book prop is stale", async () => {
		const view = await render(
			<Harness book={makeBook({ rating: null })} finish={finishOf(true)} />,
		);
		await act(async () => view.getButton("Rate 4 stars").click());
		await flush();
		await act(async () => view.getButton("toggle").click());
		await act(async () => view.getButton("toggle").click());
		expect(view.container.querySelector("fieldset")?.getAttribute("aria-label")).toBe(
			"Rated 4 out of 5",
		);
	});

	it("a failed write rolls back, says so and finishes nothing", async () => {
		updateBook.mockRejectedValue(new Error("disk"));
		const finish = finishOf(false);
		const view = await render(<Harness book={makeBook({ rating: null })} finish={finish} />);
		await act(async () => view.getButton("Rate 2 stars").click());
		await flush();
		expect(toastError).toHaveBeenCalled();
		expect(finish.set).not.toHaveBeenCalled();
		expect(view.text()).toContain("How was it?");
	});

	it("a failed first tap never undoes a later one", async () => {
		let failFirst: (error: Error) => void = () => {};
		updateBook
			.mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)))
			.mockResolvedValueOnce(undefined);
		const view = await render(
			<Harness book={makeBook({ rating: null })} finish={finishOf(true)} />,
		);
		await act(async () => view.getButton("Rate 2 stars").click());
		await act(async () => view.getButton("Rate 5 stars").click());
		await act(async () => failFirst(new Error("disk")));
		await flush();
		expect(view.container.querySelector("fieldset")?.getAttribute("aria-label")).toBe(
			"Rated 5 out of 5",
		);
	});
});
