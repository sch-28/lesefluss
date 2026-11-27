import { wordPos } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { click, render } from "../../../test/render";

const mergePageBooks = vi.hoisted(() => vi.fn(async (_pair: unknown) => true));
vi.mock("../../../services/book-import/page-book-link", () => ({ mergePageBooks }));
vi.mock("../../../services/sync", () => ({ scheduleSyncPush: () => {} }));
vi.mock("../../../components/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { PageBookMergeDialog } = await import("../page-book-merge-dialog");

const pageBook = (id: string, addedAt: number, page: number, filePath: string | null) =>
	makeBook({
		id,
		title: "Akira 01",
		addedAt,
		fileFormat: "pdf",
		positionUnit: "page",
		sourceSha256: "a".repeat(64),
		wordCount: 180_000,
		wordPosition: wordPos(page * 1000),
		filePath,
	});

const mine = pageBook("mine", 1, 10, "originals/a.pdf");
const synced = pageBook("synced", 2, 64, null);
const button = (label: string) =>
	[...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

afterEach(() => {
	document.body.innerHTML = "";
	localStorage.clear();
	mergePageBooks.mockClear();
});

describe("two entries of one page-book file", () => {
	it("offers Keep one with the further page, and merges that pair", async () => {
		await render(<PageBookMergeDialog books={[synced, mine]} />);
		expect(document.body.textContent).toContain("You already have this book");
		expect(document.body.textContent).toContain("further place, page 65 of 180");
		const keepOne = button("Keep one");
		if (!keepOne) throw new Error("no Keep one");
		await click(keepOne);
		expect(mergePageBooks.mock.calls[0][0]).toEqual({ keep: mine, drop: synced });
		expect(button("Keep one")).toBeUndefined();
	});

	it("does not ask again after Keep both", async () => {
		const first = await render(<PageBookMergeDialog books={[synced, mine]} />);
		const keepBoth = button("Keep both");
		if (!keepBoth) throw new Error("no Keep both");
		await click(keepBoth);
		first.unmount();
		await render(<PageBookMergeDialog books={[synced, mine]} />);
		expect(document.body.textContent).not.toContain("You already have this book");
		expect(mergePageBooks).not.toHaveBeenCalled();
	});

	it("leaves a second import on this device alone: both files here", async () => {
		await render(
			<PageBookMergeDialog books={[mine, pageBook("again", 2, 1, "originals/a.pdf")]} />,
		);
		expect(document.body.textContent).not.toContain("You already have this book");
	});
});
