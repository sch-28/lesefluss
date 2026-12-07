import { afterEach, describe, expect, it, vi } from "vitest";

const authedFetch = vi.fn();
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch,
}));
const saveSyncedFiles = vi.fn();
vi.mock("../content-quota", () => ({ saveSyncedFiles }));

const { AuthedFetchError, REQUEST_TIMEOUT_MS } = await import("../../authed-fetch");
const { dropReservation, getSyncedFiles, stopSyncingFile } = await import("../synced-files");

afterEach(() => {
	authedFetch.mockReset();
	saveSyncedFiles.mockReset();
});

describe("synced files", () => {
	it("reads the list from the server", async () => {
		const body = { usedBytes: 1, quotaBytes: 2, originalBytes: 1, files: [] };
		authedFetch.mockResolvedValue(new Response(JSON.stringify(body)));
		expect(await getSyncedFiles()).toEqual(body);
		expect(authedFetch).toHaveBeenCalledWith("/api/sync/originals/list", {
			signal: expect.any(AbortSignal),
		});
		expect(saveSyncedFiles).toHaveBeenCalledWith(body);
	});

	it("gives the list request a deadline, so a hung list ends in a failure", async () => {
		const deadline = new AbortController();
		const deadlines = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
		authedFetch.mockImplementation(
			(_path: string, init: RequestInit) =>
				new Promise((_resolve, reject) =>
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
				),
		);
		const listed = getSyncedFiles();
		expect(deadlines).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
		deadlines.mockRestore();
		deadline.abort(new DOMException("hung", "TimeoutError"));
		await expect(listed).rejects.toThrow("hung");
		expect(saveSyncedFiles).not.toHaveBeenCalled();
	});

	it("stops syncing by fingerprint alone", async () => {
		authedFetch.mockResolvedValue(new Response(null, { status: 204 }));
		await stopSyncingFile("d".repeat(64));
		expect(authedFetch).toHaveBeenCalledWith("/api/sync/originals/remove", {
			method: "POST",
			body: JSON.stringify({ sha256: "d".repeat(64) }),
		});
	});

	it("counts a copy already gone or already being removed as stopped, and any other failure as a failure", async () => {
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(404, "", null));
		await expect(stopSyncingFile("d".repeat(64))).resolves.toBeUndefined();
		authedFetch.mockRejectedValueOnce(
			new AuthedFetchError(409, "", { error: "This file is being removed" }),
		);
		await expect(stopSyncingFile("d".repeat(64))).resolves.toBeUndefined();
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(502, "", null));
		await expect(stopSyncingFile("d".repeat(64))).rejects.toThrow("502");
	});

	it("drops only a reservation: a file the server stored meanwhile is reported, not removed", async () => {
		authedFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
		await expect(dropReservation("d".repeat(64))).resolves.toBe("dropped");
		expect(authedFetch).toHaveBeenCalledWith("/api/sync/originals/remove", {
			method: "POST",
			body: JSON.stringify({ sha256: "d".repeat(64), onlyPending: true }),
		});
		authedFetch.mockRejectedValueOnce(
			new AuthedFetchError(409, "", { error: "This file is stored", stored: true }),
		);
		await expect(dropReservation("d".repeat(64))).resolves.toBe("stored");
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(502, "", null));
		await expect(dropReservation("d".repeat(64))).rejects.toThrow("502");
	});
});
