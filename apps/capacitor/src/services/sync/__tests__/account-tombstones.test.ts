import {
	formatSyncCapabilities,
	SERVER_SYNC_CAPABILITIES,
	SYNC_CAPABILITIES_HEADER,
	SYNC_HAVE_REVS_HEADER,
	type SyncResponse,
} from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/preferences", () => ({
	Preferences: { get: vi.fn(async () => ({ value: null })), set: vi.fn(), remove: vi.fn() },
}));
vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));
vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: async () => true,
}));

let response: Partial<SyncResponse> = {};
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async () => Response.json(response)),
}));

const { fetchAccountTombstones } = await import("../index");
const { authedFetch } = await import("../../authed-fetch");

describe("fetchAccountTombstones", () => {
	it("collects the deleted rows a restore must not bring back, and the books the account holds", async () => {
		response = {
			books: [{ bookId: "gone", deleted: true }, { bookId: "live" }] as SyncResponse["books"],
			series: [{ seriesId: "s0", deleted: true }] as SyncResponse["series"],
			highlights: [
				{ highlightId: "h0", deleted: true },
				{ highlightId: "h1" },
			] as SyncResponse["highlights"],
			glossaryEntries: [
				{ entryId: "g0", deleted: true },
				{ entryId: "g1" },
			] as SyncResponse["glossaryEntries"],
			deletedSessionIds: ["r0"],
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		};
		const tombstones = await fetchAccountTombstones([
			{ id: "live", contentRev: 3 },
			{ id: "other", contentRev: 1 },
		]);
		expect(tombstones).toEqual({
			bookIds: new Set(["gone"]),
			seriesIds: new Set(["s0"]),
			sessionIds: new Set(["r0"]),
			highlightIds: new Set(["h0"]),
			glossaryIds: new Set(["g0"]),
			liveBookIds: new Set(["live"]),
		});
		// Every capability, so the server withholds no raised book's rows, and the
		// revisions held, so it sends no text the device already has.
		const [, init] = vi.mocked(authedFetch).mock.calls[0] ?? [];
		const headers = (init as { headers: Record<string, string> }).headers;
		expect(headers[SYNC_CAPABILITIES_HEADER]).toBe(formatSyncCapabilities());
		expect(headers[SYNC_HAVE_REVS_HEADER]).toBe("live@3");
		expect(headers["X-Sync-Have"]).toBe("live,other");
	});
});
