import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportSlot } from "../../../../services/db/queries/collections";
import { flush, type Rendered, render } from "../../../../test/render";

const files = [
	{ id: "f1", name: "a.epub", path: "a.epub" },
	{ id: "f2", name: "b.epub", path: "b.epub" },
];
let scanFiles: typeof files = files;
let pickerKind: "folder" | "files" = "folder";
let scanError: Error | null = null;
const toastWarning = vi.fn();
const appendBooksToCollection = vi.fn(async (_id: string, _bookIds: string[]) => {});
const fillCollectionSlot = vi.fn(async (_slot: unknown, _bookId: string) => {});
const toastError = vi.fn();
let releaseProbes: () => void = () => {};
/** Each probed file's fingerprint and whether the library has it, by name; else its own name. */
let fileFacts: Record<string, { sha256: string; libraryBook: { id: string } | null }> = {};
let probesDone = Promise.resolve();

vi.mock("../../../../services/book-import", () => ({
	batchPickerKind: () => pickerKind,
	pickBookFolder: async () => {
		if (scanError) throw scanError;
		return { files: scanFiles, truncated: false, otherFiles: 0 };
	},
	probeScannedFile: async (file: { name: string }) => {
		await probesDone;
		return {
			probe: {
				title: file.name.replace(".epub", ""),
				author: null,
				coverImage: null,
				format: "epub",
			},
			...(fileFacts[file.name] ?? { sha256: file.name, libraryBook: null }),
		};
	},
	importScannedFile: async (file: { id: string }) => ({ id: `book-${file.id}` }),
}));
vi.mock("../../../../services/db/queries/collections", () => ({
	appendBooksToCollection: (id: string, bookIds: string[]) => appendBooksToCollection(id, bookIds),
	fillCollectionSlot: (slot: unknown, bookId: string) => fillCollectionSlot(slot, bookId),
}));
vi.mock("../../../../services/sync", () => ({ scheduleSyncPush: () => {} }));
vi.mock("../../../../components/toast", () => ({
	toast: { error: (m: string) => toastError(m), warning: (m: string) => toastWarning(m) },
}));

const { useFolderImport } = await import("../use-folder-import");

let hook: ReturnType<typeof useFolderImport>;
let rendered: Rendered;
const NO_TITLES: ReadonlySet<string> = new Set();
const onClose = () => {};

const Probe = ({
	target,
	titles = NO_TITLES,
	slot,
}: {
	target?: string;
	slot?: ImportSlot;
	titles?: ReadonlySet<string>;
}) => {
	hook = useFolderImport(titles, onClose, target, slot);
	return null;
};

async function importFolder(target?: string, slot?: ImportSlot) {
	rendered = await render(<Probe target={target} slot={slot} />);
	await act(async () => hook.start());
	await flush();
	await act(async () => hook.beginImport());
	await flush();
}

beforeEach(() => {
	probesDone = Promise.resolve();
	fileFacts = {};
	scanFiles = files;
	pickerKind = "folder";
	scanError = null;
	appendBooksToCollection.mockReset();
	fillCollectionSlot.mockReset();
	toastError.mockClear();
	toastWarning.mockClear();
});
afterEach(() => rendered.unmount());

describe("useFolderImport into a collection", () => {
	it("adds every imported book to the target collection", async () => {
		await importFolder("c1");
		expect(appendBooksToCollection.mock.calls).toEqual([
			["c1", ["book-f1"]],
			["c1", ["book-f2"]],
		]);
		expect(hook.result?.imported).toBe(2);
	});

	it("still counts a book imported when it can't join", async () => {
		appendBooksToCollection.mockRejectedValueOnce(new Error("disk"));
		await importFolder("c1");
		expect(hook.result).toMatchObject({ imported: 2, failures: [] });
		expect(toastError).toHaveBeenCalledWith("1 book couldn't be added to the collection");
	});

	it("adds an owned file's book to the collection instead of a second copy (LESE-432.9)", async () => {
		fileFacts = { "a.epub": { sha256: "kept", libraryBook: { id: "owned" } } };
		await importFolder("c1");
		expect(appendBooksToCollection.mock.calls).toEqual([
			["c1", ["owned"]],
			["c1", ["book-f2"]],
		]);
		expect(hook.result?.imported).toBe(2);
		expect(hook.joinedOwned).toBe(1);
	});

	it("puts a single file on the empty place the import was started from (LESE-432.9 ac-3)", async () => {
		const slot: ImportSlot = { collectionId: "c1", kind: "number", index: 3 };
		scanFiles = [files[0]];
		await importFolder("c1", slot);
		expect(fillCollectionSlot.mock.calls).toEqual([[slot, "book-f1"]]);
		expect(appendBooksToCollection).not.toHaveBeenCalled();
		rendered.unmount();

		scanFiles = files;
		fillCollectionSlot.mockClear();
		await importFolder("c1", slot);
		expect(fillCollectionSlot).not.toHaveBeenCalled();
		expect(appendBooksToCollection).toHaveBeenCalledTimes(2);
	});

	it("joins nothing without a target", async () => {
		await importFolder();
		expect(hook.result?.imported).toBe(2);
		expect(appendBooksToCollection).not.toHaveBeenCalled();
	});
});

describe("useFolderImport while files are checked", () => {
	it("imports nothing until every file is checked, and leaves duplicates unticked", async () => {
		probesDone = new Promise((resolve) => {
			releaseProbes = resolve;
		});
		rendered = await render(<Probe titles={new Set(["b"])} />);
		await act(async () => hook.start());
		await flush();
		expect(hook.pendingProbes).toBe(2);
		await act(async () => hook.beginImport());
		expect(hook.phase).toBe("review");

		act(() => hook.selectAll(true));
		expect(hook.candidates.map((c) => c.selected)).toEqual([true, false]);

		await act(async () => releaseProbes());
		await flush();
		expect(hook.pendingProbes).toBe(0);
		expect(hook.candidates.map((c) => c.selected)).toEqual([true, false]);
		await act(async () => hook.beginImport());
		await flush();
		expect(hook.result?.imported).toBe(1);
	});
});

describe("useFolderImport duplicates by file (LESE-414.4 ac-1)", () => {
	it("marks a file the library has and a second identical file, and imports neither", async () => {
		scanFiles = [...files, { id: "f3", name: "c.epub", path: "c.epub" }];
		fileFacts = {
			"a.epub": { sha256: "same", libraryBook: null },
			"b.epub": { sha256: "same", libraryBook: null },
			"c.epub": { sha256: "kept", libraryBook: { id: "owned" } },
		};
		rendered = await render(<Probe />);
		await act(async () => hook.start());
		await flush();
		expect(hook.pendingProbes).toBe(0);
		expect(hook.candidates.map((c) => c.selected)).toEqual([true, false, false]);
		expect([...hook.duplicates]).toEqual([
			["f2", "scan"],
			["f3", "library"],
		]);
		await act(async () => hook.beginImport());
		await flush();
		expect(hook.result?.imported).toBe(1);
	});
});

describe("useFolderImport wording", () => {
	it("talks about a folder where the picker opens one", async () => {
		scanFiles = [];
		rendered = await render(<Probe />);
		expect(hook.copy.scanning).toBe("Scanning folder…");
		await act(async () => hook.start());
		expect(toastWarning).toHaveBeenCalledWith("No books found in that folder");
	});

	it("talks about files where the picker selects several files", async () => {
		pickerKind = "files";
		scanFiles = [];
		rendered = await render(<Probe />);
		expect(hook.copy.scanning).toBe("Reading files…");
		await act(async () => hook.start());
		expect(toastWarning).toHaveBeenCalledWith("None of those files is a book");
	});

	it("says the files could not be read when the multi-file scan fails", async () => {
		pickerKind = "files";
		scanError = new Error("disk gone");
		rendered = await render(<Probe />);
		await act(async () => hook.start());
		expect(toastError).toHaveBeenCalledWith("Couldn't read those files");
	});
});
