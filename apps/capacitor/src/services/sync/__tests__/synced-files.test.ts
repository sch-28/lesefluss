import { afterEach, describe, expect, it, vi } from "vitest";

const authedFetch = vi.fn();
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch,
}));
const saveSyncedFiles = vi.fn();
vi.mock("../content-quota", () => ({ saveSyncedFiles }));

const { AuthedFetchError } = await import("../../authed-fetch");
const { getSyncedFiles, stopSyncingFile } = await import("../synced-files");

afterEach(() => {
	authedFetch.mockReset();
	saveSyncedFiles.mockReset();
});

describe("synced files", () => {
	it("reads the list from the server", async () => {
		const body = { usedBytes: 1, quotaBytes: 2, originalBytes: 1, files: [] };
		authedFetch.mockResolvedValue(new Response(JSON.stringify(body)));
		expect(await getSyncedFiles()).toEqual(body);
		expect(authedFetch).toHaveBeenCalledWith("/api/sync/originals/list");
		expect(saveSyncedFiles).toHaveBeenCalledWith(body);
	});

	it("stops syncing by fingerprint alone", async () => {
		authedFetch.mockResolvedValue(new Response(null, { status: 204 }));
		await stopSyncingFile("d".repeat(64));
		expect(authedFetch).toHaveBeenCalledWith("/api/sync/originals/remove", {
			method: "POST",
			body: JSON.stringify({ sha256: "d".repeat(64) }),
		});
	});

	it("counts a copy already gone as stopped, and any other failure as a failure", async () => {
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(404, "", null));
		await expect(stopSyncingFile("d".repeat(64))).resolves.toBeUndefined();
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(502, "", null));
		await expect(stopSyncingFile("d".repeat(64))).rejects.toThrow("502");
	});
});
