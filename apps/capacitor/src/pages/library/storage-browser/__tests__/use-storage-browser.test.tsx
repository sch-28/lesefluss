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

const source = {
	root: "comics/",
	sortsByName: true,
	list: async () => ({ title: "", entries: [fileOf("1.cbz"), fileOf("2.cbz")], cursor: null }),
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
}));
vi.mock("@/services/connectors/storage-import", async (original) => ({
	...(await original<typeof import("@/services/connectors/storage-import")>()),
	...calls,
	storageSourceFor: async () => source,
	listAllFiles: async () => [fileOf("1.cbz"), fileOf("2.cbz")],
}));
vi.mock("@/contexts/import-staging-context", () => ({
	useImportStaging: () => ({ stage: vi.fn() }),
}));
vi.mock("@/services/db/queries/books", async (original) => ({
	...(await original<typeof import("@/services/db/queries/books")>()),
	getBookIdsBySource: async () => new Map(),
}));
vi.mock("@/services/sync", () => ({ scheduleSyncPush: vi.fn() }));

const { useStorageBrowser } = await import("../use-storage-browser");

type Browser = ReturnType<typeof useStorageBrowser>;
let browser: Browser;
function Probe() {
	browser = useStorageBrowser("c1", "Shelf");
	return null;
}

let view: Rendered | undefined;
afterEach(() => view?.unmount());
beforeEach(async () => {
	vi.clearAllMocks();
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
