import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageFile, StorageSource } from "@/services/connectors/storage-source";
import { flush, type Rendered, render } from "@/test/render";
import type { ImportSettings } from "../import-sheet";

const fileOf = (name: string): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size: 10,
	sourcePath: `comics/${name}`,
	href: name,
});

const listing = { title: "", entries: [fileOf("1.cbz"), fileOf("2.cbz")], cursor: null };
const source = {
	connectorId: "c1",
	root: "comics/",
	sortsByName: true,
	list: vi.fn(async () => listing),
	folderPath: (location: string) => location,
} as unknown as StorageSource;

const calls = vi.hoisted(() => ({
	importRemoteFiles: vi.fn(async () => ({
		imported: 2,
		alreadyHad: 0,
		failures: [],
		cancelled: false as boolean,
		collectionId: "col1" as string | null,
	})),
	stageStorageFile: vi.fn(async () => ({})),
	listAllFiles: vi.fn(async () => [fileOf("1.cbz"), fileOf("2.cbz")]),
}));
vi.mock("@/services/connectors/storage-import", async (original) => ({
	...(await original<typeof import("@/services/connectors/storage-import")>()),
	...calls,
	storageSourceFor: async () => source,
}));
vi.mock("@/contexts/import-staging-context", () => ({
	useImportStaging: () => ({ stage: vi.fn() }),
}));
vi.mock("@/services/db/queries/books", async (original) => ({
	...(await original<typeof import("@/services/db/queries/books")>()),
	getBookIdsBySource: async () => inLibrary,
}));
vi.mock("@/services/sync", () => ({ scheduleSyncPush: vi.fn() }));
let inLibrary = new Map<string, string>();
let members: string[] = [];
vi.mock("@/services/db/queries/collections", async (original) => ({
	...(await original<typeof import("@/services/db/queries/collections")>()),
	getCollectionBookIds: async () => members,
}));
const watchFolder = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/services/connectors/folder-watch", () => ({ watchFolder }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast }));

const { runPercent, useStorageBrowser } = await import("../use-storage-browser");

type Browser = ReturnType<typeof useStorageBrowser>;
let browser: Browser;
let percents: number[] = [];
// Each test its own connection: the browser remembers a connection's last folder.
let mounts = 0;
let connectionId = "c1";
let into: string | undefined;
function Probe() {
	browser = useStorageBrowser(connectionId, "Shelf", into);
	if (browser.run) percents.push(browser.run.percent);
	return null;
}

let view: Rendered | undefined;
afterEach(() => view?.unmount());
beforeEach(async () => {
	vi.clearAllMocks();
	inLibrary = new Map();
	members = [];
	into = undefined;
	percents = [];
	connectionId = `c${++mounts}`;
	view = await render(<Probe />);
	await flush();
});

const pick = async (...names: string[]) => {
	for (const name of names) await act(async () => browser.toggle(fileOf(name)));
};

const settingsOf = (over: Partial<ImportSettings> = {}): ImportSettings => ({
	name: "Shelf",
	kind: "collection",
	display: "card",
	mode: "stream",
	watch: false,
	...over,
});

/** Asks for the folder and confirms the sheet with `settings`. */
const importFolder = async (settings: ImportSettings) => {
	await act(async () => browser.askFolder());
	await flush();
	await act(async () => browser.confirmImport(settings));
	await flush();
};

describe("opened from a collection (LESE-426)", () => {
	it("blocks only that collection's own books and adds even one file straight into it", async () => {
		view?.unmount();
		inLibrary = new Map([
			["comics/1.cbz", "b1"],
			["comics/2.cbz", "b2"],
		]);
		members = ["b1"];
		into = "hickman";
		view = await render(<Probe />);
		await flush();
		expect([...browser.inLibrary]).toEqual(["comics/1.cbz"]);
		await pick("1.cbz", "2.cbz");
		expect([...browser.picked.keys()]).toEqual(["2.cbz"]);
		await act(async () => browser.askPicked());
		await act(async () => browser.confirmImport(settingsOf({ kind: "none" })));
		await flush();
		expect(calls.stageStorageFile).not.toHaveBeenCalled();
		expect(calls.importRemoteFiles).toHaveBeenCalledWith(
			expect.objectContaining({ files: [fileOf("2.cbz")], intoCollectionId: "hickman" }),
		);
		expect(calls.importRemoteFiles.mock.calls[0]).not.toHaveProperty("0.collectionName");
		expect(watchFolder).not.toHaveBeenCalled();
	});

	it("a folder asks only for the files not yet in the collection", async () => {
		view?.unmount();
		inLibrary = new Map([["comics/1.cbz", "b1"]]);
		members = ["b1"];
		into = "hickman";
		view = await render(<Probe />);
		await flush();
		await act(async () => browser.askFolder());
		await flush();
		expect(browser.request?.files).toEqual([fileOf("2.cbz")]);
	});
});

describe("the import sheet before every storage import (LESE-371)", () => {
	it("asks first, with the folder's files and a watchable path, and imports nothing yet", async () => {
		await act(async () => browser.askFolder());
		await flush();
		expect(browser.request).toEqual({
			scope: "folder",
			files: [fileOf("1.cbz"), fileOf("2.cbz")],
			defaultName: "Shelf",
			folderPath: "comics/",
		});
		expect(calls.importRemoteFiles).not.toHaveBeenCalled();
		await act(async () => browser.cancelImport());
		expect(browser.request).toBeNull();
		expect(calls.importRemoteFiles).not.toHaveBeenCalled();
	});

	it("asks for the picked files too, with no folder to watch", async () => {
		await pick("1.cbz");
		await act(async () => browser.askPicked());
		expect(browser.request).toMatchObject({
			scope: "picked",
			files: [fileOf("1.cbz")],
			folderPath: null,
		});
	});

	it("imports with the chosen name, kind, look and mode", async () => {
		await importFolder(
			settingsOf({ name: "FF", kind: "series", display: "shelf", mode: "download" }),
		);
		expect(calls.importRemoteFiles).toHaveBeenCalledWith(
			expect.objectContaining({
				collectionName: "FF",
				collectionShape: { series: true, display: "shelf" },
				mode: "download",
				folderPath: "comics/",
			}),
		);
		expect(watchFolder).not.toHaveBeenCalled();
	});

	it("watches the folder when asked, into the same collection", async () => {
		await importFolder(settingsOf({ name: "FF", watch: true }));
		expect(watchFolder).toHaveBeenCalledWith({ connectorId: "c1", path: "comics/" }, "FF", {
			series: false,
			display: "card",
		});
	});

	it("does not watch a folder whose import was cancelled or made nothing", async () => {
		for (const ended of [
			{ cancelled: true, collectionId: "col1" },
			{ cancelled: false, collectionId: null },
		]) {
			calls.importRemoteFiles.mockResolvedValueOnce({
				imported: 0,
				alreadyHad: 0,
				failures: [],
				...ended,
			});
			await importFolder(settingsOf({ name: "FF", watch: true }));
		}
		expect(watchFolder).not.toHaveBeenCalled();
	});

	it("adds just books without a collection, and one loose file goes to Add book", async () => {
		await importFolder(settingsOf({ kind: "none" }));
		expect(calls.importRemoteFiles).toHaveBeenCalledWith(
			expect.objectContaining({ collectionName: undefined }),
		);
		await pick("1.cbz");
		await act(async () => browser.askPicked());
		await act(async () => browser.confirmImport(settingsOf({ kind: "none", mode: "download" })));
		await flush();
		expect(calls.stageStorageFile).toHaveBeenCalledWith(
			source,
			expect.objectContaining({ name: "1.cbz" }),
			"download",
			expect.anything(),
		);
	});

	it("says so instead of asking when the folder has no books", async () => {
		calls.listAllFiles.mockResolvedValueOnce([]);
		await act(async () => browser.askFolder());
		await flush();
		expect(browser.request).toBeNull();
	});
});

describe("the storage browser's states (LESE-365)", () => {
	it("drops the old folder's rows while the next one loads", async () => {
		let finish: (page: typeof listing) => void = () => {};
		vi.mocked(source.list).mockImplementationOnce(
			() => new Promise((resolve) => (finish = resolve)),
		);
		await act(async () => browser.open({ location: "comics/part-7/", title: "part-7" }));
		expect(browser.entries).toEqual([]);
		expect(browser.loading).toBe(true);
		expect(browser.trail.map((c) => c.title)).toEqual(["Shelf", "part-7"]);
		await act(async () => finish({ ...listing, entries: [fileOf("9.cbz")] }));
		expect(browser.entries.map((e) => e.name)).toEqual(["9.cbz"]);
		expect(browser.loading).toBe(false);
	});

	it("comes back to the last folder after leaving, as after an import's Add book page (LESE-372)", async () => {
		await act(async () => browser.open({ location: "comics/part-7/", title: "part-7" }));
		view?.unmount();
		vi.mocked(source.list).mockClear();
		view = await render(<Probe />);
		await flush();
		expect(browser.trail.map((c) => c.title)).toEqual(["Shelf", "part-7"]);
		expect(source.list).toHaveBeenCalledWith("comics/part-7/", null);
	});

	it.each([
		["gone", () => Promise.reject(new Error("SOURCE_NOT_FOUND"))],
		["empty", async () => ({ ...listing, entries: [] })],
	])("opens the root when the remembered folder is %s now (LESE-391)", async (_, gone) => {
		await act(async () => browser.open({ location: "comics/part-7/", title: "part-7" }));
		view?.unmount();
		vi.mocked(source.list).mockClear();
		vi.mocked(source.list).mockImplementationOnce(gone as never);
		view = await render(<Probe />);
		await flush();
		expect(browser.trail.map((c) => c.title)).toEqual(["Shelf"]);
		expect(vi.mocked(source.list).mock.calls).toEqual([
			["comics/part-7/", null],
			["comics/", null],
		]);
		expect(browser.error).toBeNull();
		expect(browser.entries.map((e) => e.name)).toEqual(["1.cbz", "2.cbz"]);
		view?.unmount();
		vi.mocked(source.list).mockClear();
		view = await render(<Probe />);
		await flush();
		expect(vi.mocked(source.list).mock.calls).toEqual([["comics/", null]]);
	});

	it("keeps the remembered folder through a passing outage (LESE-391)", async () => {
		await act(async () => browser.open({ location: "comics/part-7/", title: "part-7" }));
		view?.unmount();
		vi.mocked(source.list).mockClear();
		vi.mocked(source.list).mockRejectedValueOnce(new Error("SOURCE_OFFLINE"));
		view = await render(<Probe />);
		await flush();
		expect(browser.trail.map((c) => c.title)).toEqual(["Shelf", "part-7"]);
		expect(browser.error).not.toBeNull();
		expect(vi.mocked(source.list).mock.calls).toEqual([["comics/part-7/", null]]);
	});

	it("fills the bar by the batch, never back to empty when the next file starts", async () => {
		type Opts = {
			onProgress: (p: { done: number; total: number; current: string }) => void;
			onFileProgress: (pct: number) => void;
		};
		let opts: Opts | undefined;
		let finish: () => void = () => {};
		calls.importRemoteFiles.mockImplementationOnce(((given: Opts) => {
			opts = given;
			return new Promise((resolve) => {
				finish = () => resolve({ imported: 2, alreadyHad: 0, failures: [], cancelled: false });
			});
		}) as never);
		await act(async () => browser.askFolder());
		await flush();
		await act(async () => browser.confirmImport(settingsOf()));
		await flush();
		const step = (fn: (o: Opts) => void) =>
			act(async () => {
				if (opts) fn(opts);
			});
		await step((o) => o.onProgress({ done: 0, total: 2, current: "1.cbz" }));
		await step((o) => o.onFileProgress(50));
		await step((o) => o.onFileProgress(100));
		await step((o) => o.onProgress({ done: 1, total: 2, current: "2.cbz" }));
		await step((o) => o.onFileProgress(30));
		await act(async () => finish());
		await flush();
		expect(percents).toEqual(expect.arrayContaining([25, 50, 65]));
		for (let i = 1; i < percents.length; i++) {
			expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
		}
	});

	it("counts a file that ends short of 100 as done", () => {
		expect(runPercent({ done: 0, total: 0, current: "" }, 40)).toBe(0);
		expect(runPercent({ done: 0, total: 1, current: "" }, 40)).toBe(40);
		expect(runPercent({ done: 3, total: 4, current: "" }, 0)).toBe(75);
		expect(runPercent({ done: 4, total: 4, current: "" }, 100)).toBe(100);
		expect(runPercent({ done: 1, total: 4, current: "" }, Number.NaN)).toBe(25);
	});
});

describe("a folder import outlives the storage browser (LESE-402)", () => {
	type Opts = {
		signal: AbortSignal;
		onProgress: (p: { done: number; total: number; current: string }) => void;
	};
	const pending = () => {
		let given: Opts | undefined;
		let finish: (result: object) => void = () => {};
		calls.importRemoteFiles.mockImplementationOnce(((opts: Opts) => {
			given = opts;
			return new Promise((resolve) => (finish = resolve));
		}) as never);
		return { opts: () => given, finish: (result: object) => act(async () => finish(result)) };
	};
	const remount = async () => {
		view?.unmount();
		view = await render(<Probe />);
		await flush();
	};

	it("keeps running when the browser is left, and shows its progress and result on return", async () => {
		const run = pending();
		await importFolder(settingsOf());
		await act(async () => run.opts()?.onProgress({ done: 24, total: 110, current: "025.cbz" }));
		view?.unmount();
		expect(run.opts()?.signal.aborted).toBe(false);
		view = await render(<Probe />);
		await flush();
		expect(browser.run?.progress).toEqual({ done: 24, total: 110, current: "025.cbz" });
		view?.unmount();
		await run.finish({
			imported: 110,
			alreadyHad: 0,
			failures: [],
			cancelled: false,
			collectionId: "col1",
		});
		await flush();
		expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Added 110 books"));
		view = await render(<Probe />);
		await flush();
		expect(browser.run).toBeNull();
		expect(browser.summary).toMatchObject({ imported: 110, total: 2 });
		await act(async () => browser.dismissSummary());
		await remount();
		expect(browser.summary).toBeNull();
	});

	it("marks the run's files as in the library in a browser opened while it ran", async () => {
		const run = pending();
		await importFolder(settingsOf());
		await remount();
		expect(browser.inLibrary.size).toBe(0);
		inLibrary = new Map([["comics/1.cbz", "b1"]]);
		await run.finish({
			imported: 1,
			alreadyHad: 0,
			failures: [],
			cancelled: false,
			collectionId: "col1",
		});
		await flush();
		expect(browser.inLibrary.size).toBe(1);
	});

	it("drops a pick whose file landed in the library meanwhile, so it is not imported twice (LESE-406)", async () => {
		const run = pending();
		await importFolder(settingsOf());
		await remount();
		await pick("1.cbz", "2.cbz");
		inLibrary = new Map([["comics/1.cbz", "b1"]]);
		await run.finish({
			imported: 1,
			alreadyHad: 0,
			failures: [],
			cancelled: false,
			collectionId: "col1",
		});
		await flush();
		expect([...browser.picked.keys()]).toEqual(["2.cbz"]);
		expect(browser.pickedFiles.map((f) => f.name)).toEqual(["2.cbz"]);
	});

	it("says a stopped run stopped, with how many were added, when nobody watches it", async () => {
		const run = pending();
		await importFolder(settingsOf());
		await act(async () => browser.run?.cancel());
		expect(run.opts()?.signal.aborted).toBe(true);
		view?.unmount();
		await run.finish({
			imported: 24,
			alreadyHad: 0,
			failures: [],
			cancelled: true,
			collectionId: "col1",
		});
		await flush();
		expect(toast.warning).toHaveBeenCalledWith(
			expect.stringMatching(/Added 24 books.*Stopped.*Start the import again to add the rest/),
		);
	});

	it("shows the result where the run was watched, with no toast", async () => {
		const run = pending();
		await importFolder(settingsOf());
		await run.finish({
			imported: 2,
			alreadyHad: 0,
			failures: [],
			cancelled: false,
			collectionId: "col1",
		});
		await flush();
		expect(browser.summary).toMatchObject({ imported: 2 });
		expect(toast.success).not.toHaveBeenCalled();
	});
});

describe("picking in the storage browser (LESE-403)", () => {
	const unavailable = { ...fileOf("4.cbz"), unavailable: "Not a book" };
	const owned = fileOf("5.cbz");
	const folder = [fileOf("1.cbz"), fileOf("2.cbz"), fileOf("3.cbz"), unavailable, owned];
	const keys = () => [...browser.picked.keys()];

	const openFolder = async (entries: StorageFile[], cursor: string | null) => {
		inLibrary = new Map([[owned.sourcePath, "b5"]]);
		view?.unmount();
		view = await render(<Probe />);
		await flush();
		vi.mocked(source.list).mockResolvedValueOnce({ title: "", entries, cursor });
		await act(async () => browser.open({ location: "comics/part-7/", title: "part-7" }));
		await flush();
	};

	it("select all picks every importable file of the folder, also pages not loaded, and again none", async () => {
		await openFolder(folder.slice(0, 2), "page-2");
		calls.listAllFiles.mockResolvedValueOnce(folder);
		expect(browser.pickAll).toBe("none");
		await act(async () => browser.togglePickAll());
		await flush();
		expect(calls.listAllFiles).toHaveBeenCalledWith(source, "comics/part-7/");
		expect(keys().sort()).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
		expect(browser.pickAll).toBe("all");
		await act(async () => browser.askPicked());
		expect(browser.request?.files.map((f) => f.name)).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
		await act(async () => browser.togglePickAll());
		expect(keys()).toEqual([]);
		expect(browser.pickAll).toBe("none");
		await pick("2.cbz");
		expect(browser.pickAll).toBe("some");
		await act(async () => browser.togglePickAll());
		await flush();
		expect(keys().sort()).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
		expect(calls.listAllFiles).toHaveBeenCalledTimes(1);
	});

	it("picks a fully loaded folder without listing it again, and never a file in the library", async () => {
		await openFolder(folder, null);
		await act(async () => browser.togglePickAll());
		expect(calls.listAllFiles).not.toHaveBeenCalled();
		expect(keys().sort()).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
		await act(async () => browser.toggle(owned));
		expect(keys()).not.toContain("5.cbz");
	});

	it("shift-click picks the importable rows between the last row clicked and this one", async () => {
		await openFolder([...folder, fileOf("6.cbz")], null);
		await act(async () => browser.toggle(folder[0]));
		await act(async () => browser.toggle(fileOf("6.cbz"), true));
		expect(keys().sort()).toEqual(["1.cbz", "2.cbz", "3.cbz", "6.cbz"]);
		await act(async () => browser.toggle(folder[2]));
		await act(async () => browser.toggle(folder[1], true));
		expect(keys().sort()).toEqual(["1.cbz", "6.cbz"]);
	});

	it("keeps the picks through Load more and drops them on leaving the folder", async () => {
		await openFolder(folder.slice(0, 2), "page-2");
		await pick("1.cbz");
		vi.mocked(source.list).mockResolvedValueOnce({
			title: "",
			entries: folder.slice(2),
			cursor: null,
		});
		await act(async () => browser.loadMore());
		await flush();
		expect(browser.entries).toHaveLength(5);
		expect(keys()).toEqual(["1.cbz"]);
		await act(async () => browser.goUpTo(0));
		await flush();
		expect(keys()).toEqual([]);
		expect(browser.pickAll).toBe("none");
	});
});
