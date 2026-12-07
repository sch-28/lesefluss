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
	getBookIdsBySource: async () => new Map(),
}));
vi.mock("@/services/sync", () => ({ scheduleSyncPush: vi.fn() }));
const watchFolder = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/services/connectors/folder-watch", () => ({ watchFolder }));

const { runPercent, useStorageBrowser } = await import("../use-storage-browser");

type Browser = ReturnType<typeof useStorageBrowser>;
let browser: Browser;
let percents: number[] = [];
// Each test its own connection: the browser remembers a connection's last folder.
let mounts = 0;
let connectionId = "c1";
function Probe() {
	browser = useStorageBrowser(connectionId, "Shelf");
	if (browser.run) percents.push(browser.run.percent);
	return null;
}

let view: Rendered | undefined;
afterEach(() => view?.unmount());
beforeEach(async () => {
	vi.clearAllMocks();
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
