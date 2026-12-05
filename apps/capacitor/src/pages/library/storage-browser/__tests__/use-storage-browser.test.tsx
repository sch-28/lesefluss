import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageFile, StorageSource } from "@/services/connectors/storage-source";
import { flush, type Rendered, render } from "@/test/render";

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
		cancelled: false,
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

const { runPercent, useStorageBrowser } = await import("../use-storage-browser");

type Browser = ReturnType<typeof useStorageBrowser>;
let browser: Browser;
const confirmSize = vi.fn(async (_total: { bytes: number; isPartial: boolean }) => true);
let percents: number[] = [];
function Probe() {
	browser = useStorageBrowser("c1", "Shelf", confirmSize);
	if (browser.run) percents.push(browser.run.percent);
	return null;
}

let view: Rendered | undefined;
afterEach(() => view?.unmount());
beforeEach(async () => {
	vi.clearAllMocks();
	percents = [];
	view = await render(<Probe />);
	await flush();
});

const pick = async (...names: string[]) => {
	for (const name of names) await act(async () => browser.toggle(fileOf(name)));
};

describe("how the storage browser imports (LESE-362)", () => {
	it("streams by default, a single file and a batch alike", async () => {
		expect(browser.mode).toBe("stream");
		await pick("1.cbz");
		await act(() => browser.importPicked());
		expect(calls.stageStorageFile).toHaveBeenCalledWith(
			source,
			expect.objectContaining({ name: "1.cbz" }),
			"stream",
			expect.anything(),
		);
		await act(() => browser.importAllAsCollection());
		expect(calls.importRemoteFiles).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "stream" }),
		);
	});

	it("downloads once the reader picks Download", async () => {
		await act(async () => browser.setMode("download"));
		await pick("1.cbz");
		await act(() => browser.importPicked());
		expect(calls.stageStorageFile).toHaveBeenCalledWith(
			source,
			expect.anything(),
			"download",
			expect.anything(),
		);
		await pick("1.cbz", "2.cbz");
		await act(() => browser.importPicked());
		expect(calls.importRemoteFiles).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "download", files: [fileOf("1.cbz"), fileOf("2.cbz")] }),
		);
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
		let running: Promise<void> = Promise.resolve();
		await act(async () => {
			running = browser.importAllAsCollection();
		});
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
		await act(async () => {
			finish();
			await running;
		});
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

	it("asks before a download with the folder's total size, and leaves it when declined", async () => {
		const big = { ...fileOf("big.cbz"), size: 2 * 1024 ** 3 };
		calls.listAllFiles.mockResolvedValueOnce([big, { ...fileOf("x.cbz"), size: null }]);
		await act(async () => browser.setMode("download"));
		let runWhileAsked: unknown = "unset";
		confirmSize.mockImplementationOnce(async () => {
			runWhileAsked = browser.run;
			return false;
		});
		await act(() => browser.importAllAsCollection());
		expect(runWhileAsked).toBeNull();
		expect(confirmSize).toHaveBeenCalledWith({ bytes: 2 * 1024 ** 3, isPartial: true });
		expect(calls.importRemoteFiles).not.toHaveBeenCalled();
		expect(browser.run).toBeNull();
	});

	it("never asks when streaming", async () => {
		await pick("1.cbz", "2.cbz");
		await act(() => browser.importPicked());
		expect(confirmSize).not.toHaveBeenCalled();
		expect(calls.importRemoteFiles).toHaveBeenCalled();
	});
});
