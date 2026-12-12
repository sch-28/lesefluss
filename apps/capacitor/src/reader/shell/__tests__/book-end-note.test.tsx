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
vi.mock("@/components/entry-dialog", async () => ({
	EntryDialog: (await import("@/test/overlay-mocks")).MockOverlay,
}));

const { useBookEndEdits } = await import("../book-end-edits");
const { EndNote } = await import("../book-end-note");

function Harness({ book }: { book: Book }) {
	const edits = useBookEndEdits(book, { isFinished: true, set: vi.fn(), byReading: vi.fn() });
	const [isShown, setShown] = useState(true);
	return (
		<>
			<button type="button" onClick={() => setShown((shown) => !shown)}>
				toggle
			</button>
			{isShown && <EndNote edits={edits} />}
		</>
	);
}

function type(el: HTMLTextAreaElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(el, value);
	el.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
	updateBook.mockReset().mockResolvedValue(undefined);
	toastError.mockReset();
});

describe("EndNote", () => {
	it("writes a note and then offers to edit it", async () => {
		const view = await render(<Harness book={makeBook({ review: null })} />);
		await act(async () => view.getButton("Add notes").click());
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => type(field, "Loved the ending"));
		await act(async () => view.getButton("Save").click());
		await flush();
		expect(updateBook).toHaveBeenCalledWith(expect.any(String), { review: "Loved the ending" });
		expect(view.container.querySelector("textarea")).toBeNull();
		expect(view.queryButton("Edit your notes")).not.toBeNull();
	});

	it("keeps a saved note across the card's remount, though the book prop is stale", async () => {
		const view = await render(<Harness book={makeBook({ review: null })} />);
		await act(async () => view.getButton("Add notes").click());
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => type(field, "Great twist"));
		await act(async () => view.getButton("Save").click());
		await flush();
		await act(async () => view.getButton("toggle").click());
		await act(async () => view.getButton("toggle").click());
		await act(async () => view.getButton("Edit your notes").click());
		expect((view.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe(
			"Great twist",
		);
	});

	it("opens with the saved note, and an emptied note clears it", async () => {
		const view = await render(<Harness book={makeBook({ review: "Old" })} />);
		await act(async () => view.getButton("Edit your notes").click());
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		expect(field.value).toBe("Old");
		await act(async () => type(field, "  "));
		await act(async () => view.getButton("Save").click());
		await flush();
		expect(updateBook).toHaveBeenCalledWith(expect.any(String), { review: null });
		expect(view.queryButton("Add notes")).not.toBeNull();
	});

	it("keeps the dialog and draft open when the write fails", async () => {
		updateBook.mockRejectedValue(new Error("disk"));
		const view = await render(<Harness book={makeBook({ review: null })} />);
		await act(async () => view.getButton("Add notes").click());
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => type(field, "Draft"));
		await act(async () => view.getButton("Save").click());
		await flush();
		expect(toastError).toHaveBeenCalled();
		expect((view.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Draft");
	});

	it("keeps pointer events from reaching the end page's swipe-back", async () => {
		const onPointerUp = vi.fn();
		const view = await render(
			<div onPointerUp={onPointerUp}>
				<Harness book={makeBook({ review: null })} />
			</div>,
		);
		await act(async () => view.getButton("Add notes").click());
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => field.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
		expect(onPointerUp).not.toHaveBeenCalled();
	});
});
