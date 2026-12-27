import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageFile } from "@/services/connectors/storage-source";
import { click, type Rendered, render } from "@/test/render";
import type { ImportSummary } from "../use-storage-browser";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
const collections = vi.hoisted(() => ({
	list: [] as Array<{ id: string; display: string | null }>,
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useCollections: () => ({ data: collections.list }) },
}));

const { ImportResult, summaryText } = await import("../import-result");

const fileOf = (name: string): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size: 10,
	sourcePath: name,
	href: name,
});

const summary = (over: Partial<ImportSummary>): ImportSummary => ({
	imported: 0,
	alreadyHad: 0,
	failures: [],
	cancelled: false,
	collectionId: null,
	bookIds: [],
	total: 0,
	...over,
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	navigate.mockClear();
});

describe("an import's result (LESE-365)", () => {
	it("never says the books are in the library when none were added", () => {
		const failed = summaryText(
			summary({ failures: [{ file: fileOf("a.cbz"), reason: "Broken" }], total: 1 }),
		);
		expect(failed).toMatchObject({ title: "No books added", tone: "failed" });
		expect(failed.line).toBe("1 file couldn't be imported.");
		expect(failed.line).not.toMatch(/in your library now/);
	});

	it("says all were there already instead of Added 0 books", () => {
		const same = summaryText(summary({ alreadyHad: 3, total: 3 }));
		expect(same.title).toBe("Already in your library");
		expect(same.line).toMatch(/All 3 were there already/);
		expect(same.title).not.toMatch(/Added 0/);
	});

	it("counts what was added beside what was there or failed", () => {
		const mixed = summaryText(
			summary({
				imported: 2,
				alreadyHad: 1,
				failures: [{ file: fileOf("a.cbz"), reason: "Broken" }],
				total: 4,
			}),
		);
		expect(mixed.title).toBe("Added 2 books");
		expect(mixed.line).toBe("1 was already in your library. 1 file couldn't be imported.");
		expect(summaryText(summary({ imported: 1, total: 1 })).line).toBe(
			"They're in your library now.",
		);
	});

	it("lists every failure by its full name in a list card", async () => {
		const long = "A very long comic name that would not fit on one line at all, part 7.cbz";
		view = await render(
			<ImportResult
				summary={summary({ failures: [{ file: fileOf(long), reason: "Too large" }], total: 1 })}
				onDone={() => {}}
			/>,
		);
		const list = view.container.querySelector('[data-testid="storage-failures"] ul');
		expect(list?.className).toContain("rounded-xl");
		expect(list?.textContent).toContain(long);
		expect(list?.innerHTML).not.toContain("truncate");
	});

	it("opens a card collection on its own page, a shelf in the library", async () => {
		collections.list = [
			{ id: "card1", display: "card" },
			{ id: "shelf1", display: null },
		];
		view = await render(
			<ImportResult
				summary={summary({ imported: 1, total: 1, collectionId: "card1" })}
				onDone={() => {}}
			/>,
		);
		await click(view.getButton("Open collection"));
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "card1" },
			replace: false,
		});
		view.unmount();
		view = await render(
			<ImportResult
				summary={summary({ imported: 1, total: 1, collectionId: "shelf1" })}
				onDone={() => {}}
			/>,
		);
		await click(view.getButton("Open collection"));
		expect(navigate).toHaveBeenLastCalledWith({
			to: "/tabs/library",
			search: { collection: "shelf1" },
			replace: false,
		});
	});

	it("offers Open collection before the collections refetch, opening the new card", async () => {
		collections.list = [];
		view = await render(
			<ImportResult
				summary={summary({ imported: 1, total: 1, collectionId: "fresh" })}
				onDone={() => {}}
			/>,
		);
		await click(view.getButton("Open collection"));
		expect(navigate).toHaveBeenLastCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "fresh" },
			replace: false,
		});
	});

	it("a file added to the collection it was opened from counts as added, not as already there (LESE-426)", () => {
		const linked = summaryText(
			summary({ alreadyHad: 1, total: 1, collectionId: "c1", bookIds: ["b1"], joined: true }),
		);
		expect(linked).toMatchObject({ title: "Added 1 book", tone: "done" });
		expect(linked.line).toBe("It's in this collection now.");
		const mixed = summaryText(
			summary({ imported: 1, alreadyHad: 1, total: 2, collectionId: "c1", joined: true }),
		);
		expect(mixed.title).toBe("Added 2 books");
		expect(mixed.line).toBe("They're in this collection now.");
	});

	it("Open collection clears the result, so the next visit starts at the files (LESE-426)", async () => {
		collections.list = [{ id: "card1", display: "card" }];
		const onDone = vi.fn();
		view = await render(
			<ImportResult
				summary={summary({ imported: 1, total: 1, collectionId: "card1" })}
				onDone={onDone}
			/>,
		);
		await click(view.getButton("Open collection"));
		expect(onDone).toHaveBeenCalledOnce();
		expect(navigate).toHaveBeenCalledOnce();
	});

	it("Open collection after adding to the collection the browser came from replaces the browser, so one back leaves it (LESE-426)", async () => {
		collections.list = [{ id: "card1", display: "card" }];
		view = await render(
			<ImportResult
				summary={summary({ imported: 1, total: 1, collectionId: "card1", joined: true })}
				onDone={() => {}}
			/>,
		);
		await click(view.getButton("Open collection"));
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "card1" },
			replace: true,
		});
	});
});
