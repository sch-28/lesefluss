import type { OriginalListResponse } from "@lesefluss/core";
import type { UseMutationResult } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { flush, render } from "../../../../test/render";

const list = (files: OriginalListResponse["files"]): OriginalListResponse => ({
	usedBytes: 10,
	quotaBytes: 100,
	originalBytes: files.reduce((n, f) => n + f.bytes, 0),
	files,
});
const atlas = { sha256: "a".repeat(64), bytes: 5, title: "Atlas" };

const getSyncedFiles = vi.hoisted(() => vi.fn<() => Promise<OriginalListResponse>>());
const stopSyncingFile = vi.hoisted(() => vi.fn(async (_sha256: string) => {}));
vi.mock("../../../sync/synced-files", () => ({ getSyncedFiles, stopSyncingFile }));
vi.mock("../../../sync", () => ({ getCloudStorage: vi.fn() }));

const { useStopSyncingFile, useSyncedFiles } = await import("../use-cloud-storage");
const { syncKeys } = await import("../query-keys");

describe("synced files hooks", () => {
	it("a stopped file leaves the list once the server answers", async () => {
		getSyncedFiles.mockResolvedValueOnce(list([atlas])).mockResolvedValueOnce(list([]));
		let files: OriginalListResponse | undefined;
		let stop: UseMutationResult<void, Error, string> | undefined;
		function Probe() {
			files = useSyncedFiles().data;
			stop = useStopSyncingFile();
			return null;
		}
		const view = await render(<Probe />);
		await flush();
		expect(files?.files).toEqual([atlas]);

		await stop?.mutateAsync(atlas.sha256);
		await flush();
		expect(stopSyncingFile.mock.calls[0]?.[0]).toBe(atlas.sha256);
		expect(files?.files).toEqual([]);
		view.unmount();
	});

	it("whatever refreshes Cloud storage refreshes the list too", async () => {
		getSyncedFiles.mockResolvedValueOnce(list([atlas])).mockResolvedValueOnce(list([]));
		let files: OriginalListResponse | undefined;
		function Probe() {
			files = useSyncedFiles().data;
			return null;
		}
		const view = await render(<Probe />);
		await flush();
		await view.queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
		await flush();
		expect(files?.files).toEqual([]);
		view.unmount();
	});
});
