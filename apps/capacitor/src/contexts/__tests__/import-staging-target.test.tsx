import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportSlot } from "../../services/db/queries/collections";
import { makeBook } from "../../test/book-fixture";
import { flush, type Rendered, render } from "../../test/render";

const written = makeBook({ id: "new-book", title: "Dune" });
const commitStagedImport = vi.fn(
	async (_staged: unknown, _patch: unknown, _series?: unknown) => written,
);
const appendBooksToCollection = vi.fn(async (_id: string, _bookIds: string[]) => {});
const fillCollectionSlot = vi.fn(async (_slot: unknown, _bookId: string) => {});
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock("../../services/book-import", () => ({
	commitStagedImport: (staged: unknown, patch: unknown, series?: unknown) =>
		commitStagedImport(staged, patch, series),
}));
vi.mock("../../services/book-upgrade", () => ({
	findUpgradeTarget: async () => null,
	upgradeFromReimport: vi.fn(),
}));
let pageBookMatch: ReturnType<typeof makeBook> | null = null;
let pageBookCopy: ReturnType<typeof makeBook> | null = null;
const attachImportToPageBook = vi.fn(async (_book: unknown, _staged: unknown) => "attached");
vi.mock("../../services/book-import/page-book-link", () => ({
	findPageBookForImport: async () => pageBookMatch,
	findCopyForImport: async () => pageBookCopy,
	attachImportToPageBook: (book: unknown, staged: unknown) => attachImportToPageBook(book, staged),
}));
vi.mock("../../services/db/queries/collections", () => ({
	appendBooksToCollection: (id: string, bookIds: string[]) => appendBooksToCollection(id, bookIds),
	fillCollectionSlot: (slot: unknown, bookId: string) => fillCollectionSlot(slot, bookId),
}));
vi.mock("../../services/sync", () => ({ scheduleSyncPush: () => {} }));
vi.mock("../../components/toast", () => ({
	toast: { error: (m: string) => toastError(m), success: (m: string) => toastSuccess(m) },
}));

const { ImportStagingProvider, IMPORT_PATH, useImportQueue, useImportStaging } = await import(
	"../import-staging-context"
);
type Staging = ReturnType<typeof useImportStaging>;
type ImportSeriesChoice = Parameters<Queue["commit"]>[1];
type Queue = ReturnType<typeof useImportQueue>;

let staging: Staging;
let queue: Queue;
let rendered: Rendered;

const Probe = () => {
	staging = useImportStaging();
	queue = useImportQueue();
	return null;
};

function makeRouter() {
	const root = createRootRoute({
		component: () => (
			<ImportStagingProvider>
				<Probe />
				<Outlet />
			</ImportStagingProvider>
		),
	});
	const home = createRoute({ getParentRoute: () => root, path: "/", component: () => null });
	const confirm = createRoute({
		getParentRoute: () => root,
		path: IMPORT_PATH,
		component: () => null,
	});
	return createRouter({
		routeTree: root.addChildren([home, confirm]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
}

async function stageAndCommit(
	targetCollectionId?: string,
	series?: ImportSeriesChoice,
	targetSlot?: ImportSlot,
	place?: Parameters<Queue["commit"]>[3],
) {
	await act(async () => {
		staging.stage({
			payload: { title: "Dune", content: "x" } as never,
			extras: {},
			targetCollectionId,
			targetSlot,
		});
	});
	await flush();
	const values = queue.initial;
	if (!values) throw new Error("nothing staged");
	await act(async () => queue.commit(values, series, undefined, place));
	await flush();
}

beforeEach(async () => {
	pageBookMatch = null;
	pageBookCopy = null;
	attachImportToPageBook.mockReset();
	attachImportToPageBook.mockResolvedValue("attached");
	commitStagedImport.mockClear();
	appendBooksToCollection.mockReset();
	fillCollectionSlot.mockReset();
	toastError.mockClear();
	toastSuccess.mockClear();
	rendered = await render(<RouterProvider router={makeRouter()} />);
	await flush();
});
afterEach(() => rendered.unmount());

describe("import into a collection", () => {
	it("adds the committed book to the collection it was started from", async () => {
		await stageAndCommit("c1");
		expect(appendBooksToCollection).toHaveBeenCalledWith("c1", ["new-book"]);
		expect(toastSuccess).toHaveBeenCalledWith('Added "Dune"');
		expect(queue.current).toBeNull();
	});

	it("joins the collection it was started from also when the series row moved the book", async () => {
		await stageAndCommit("c1", { kind: "none" });
		expect(commitStagedImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
			kind: "none",
		});
		expect(appendBooksToCollection).toHaveBeenCalledWith("c1", ["new-book"]);
	});

	it("fills the empty place it was started from, unless the reader sent the book elsewhere (LESE-432.9 ac-3)", async () => {
		const slot: ImportSlot = { collectionId: "c1", kind: "entry", entryId: "e2", index: 2 };
		await stageAndCommit("c1", undefined, slot);
		expect(fillCollectionSlot.mock.calls).toEqual([[slot, "new-book"]]);
		fillCollectionSlot.mockClear();
		await stageAndCommit("c1", { kind: "none" }, slot, "elsewhere");
		expect(fillCollectionSlot).not.toHaveBeenCalled();
		expect(appendBooksToCollection).not.toHaveBeenCalled();
	});

	it("adds the book the library already has instead of offering a second copy (LESE-432.9)", async () => {
		pageBookCopy = makeBook({ id: "owned", title: "Dune" });
		await act(async () => {
			staging.stage({
				payload: { title: "Dune", content: "x" } as never,
				extras: {},
				targetCollectionId: "c1",
			});
		});
		await flush();
		expect(appendBooksToCollection.mock.calls).toEqual([["c1", ["owned"]]]);
		expect(commitStagedImport).not.toHaveBeenCalled();
		expect(queue.current).toBeNull();
		expect(toastSuccess).toHaveBeenCalledWith(
			'"Dune" is in your library already. Added to the collection',
		);
	});

	it("offers the copy as before when the owned book cannot join (LESE-432.9)", async () => {
		pageBookCopy = makeBook({ id: "owned", title: "Dune" });
		appendBooksToCollection.mockRejectedValueOnce(new Error("disk"));
		await act(async () => {
			staging.stage({
				payload: { title: "Dune", content: "x" } as never,
				extras: {},
				targetCollectionId: "c1",
			});
		});
		await flush();
		expect(queue.current).not.toBeNull();
		expect(queue.copyHint).toContain("Already in your library");
	});

	it("leaves collections alone for an import without a target", async () => {
		await stageAndCommit();
		expect(commitStagedImport).toHaveBeenCalledTimes(1);
		expect(appendBooksToCollection).not.toHaveBeenCalled();
	});

	it("keeps the book and says so when joining fails", async () => {
		appendBooksToCollection.mockRejectedValueOnce(new Error("disk"));
		await stageAndCommit("c1");
		expect(commitStagedImport).toHaveBeenCalledTimes(1);
		expect(toastError).toHaveBeenCalledWith('Added "Dune", but not to the collection');
		expect(queue.current).toBeNull();
	});
});

describe("an import that is a synced page book's file (LESE-280)", () => {
	const synced = makeBook({ id: "saga", title: "Saga", positionUnit: "page" });

	async function stage() {
		await act(async () => {
			staging.stage({
				payload: { title: "Saga", content: "", pageCount: 3 } as never,
				extras: {},
			});
		});
		await flush();
	}

	it("links at once, with no offer, and says it was linked", async () => {
		pageBookMatch = synced;
		await stage();
		expect(attachImportToPageBook).toHaveBeenCalledWith(synced, expect.anything());
		expect(commitStagedImport).not.toHaveBeenCalled();
		expect(toastSuccess).toHaveBeenCalledWith('Attached to "Saga"');
		expect(queue.current).toBeNull();
	});

	it("becomes a book of its own when the page book took another file meanwhile", async () => {
		pageBookMatch = synced;
		attachImportToPageBook.mockResolvedValue("gone");
		await stage();
		expect(queue.current).not.toBeNull();
		expect(queue.isCheckingAttach).toBe(false);
		expect(queue.attachCandidate).toBeNull();
		expect(toastSuccess).not.toHaveBeenCalled();
	});

	it("falls back to the offer when linking fails", async () => {
		pageBookMatch = synced;
		attachImportToPageBook.mockRejectedValue(new Error("disk"));
		await stage();
		expect(queue.current).not.toBeNull();
		expect(queue.attachCandidate?.id).toBe("saga");
	});

	it("is a copy on a device that already holds the file: no page book matches", async () => {
		await stage();
		expect(attachImportToPageBook).not.toHaveBeenCalled();
		expect(queue.attachCandidate).toBeNull();
		expect(queue.isCheckingAttach).toBe(false);
		expect(queue.copyHint).toBeNull();
	});

	it("says the file is already in the library when a page book here has it (LESE-300)", async () => {
		pageBookCopy = makeBook({ id: "nums", title: "nums", positionUnit: "page" });
		await stage();
		expect(attachImportToPageBook).not.toHaveBeenCalled();
		expect(queue.attachCandidate).toBeNull();
		expect(queue.copyHint).toBe('Already in your library as "nums". Saving adds a second copy.');
	});
});
