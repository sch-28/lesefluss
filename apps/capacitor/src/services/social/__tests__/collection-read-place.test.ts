// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authedFetch: vi.fn(), respond: vi.fn() }));
vi.mock("../../authed-fetch", () => ({ authedFetch: mocks.authedFetch }));
vi.mock("../buddy-reads", () => ({ buddyReadsClient: { respond: mocks.respond } }));

const { startCollectionReadPlace } = await import("../collection-reads");

const body = { shareId: "00000000-0000-4000-8000-000000000001", index: 0, version: 1 };
const started = (value: unknown) =>
	mocks.authedFetch.mockResolvedValue({ json: async () => value } as Response);

describe("starting a place of a list read together", () => {
	beforeEach(() => {
		mocks.authedFetch.mockReset();
		mocks.respond.mockReset();
	});

	it("is in the place at once when the server sends no invite", async () => {
		started({ buddyReadId: "br1", inviteId: null });
		expect(await startCollectionReadPlace(body)).toEqual({ buddyReadId: "br1", bookId: null });
		expect(mocks.respond).not.toHaveBeenCalled();
	});

	it("accepts the invite the server asked again and opens the book it names", async () => {
		started({ buddyReadId: "br1", inviteId: "i1" });
		mocks.respond.mockResolvedValue({ buddyReadId: "br1", bookId: "copy1" });
		expect(await startCollectionReadPlace(body)).toEqual({ buddyReadId: "br1", bookId: "copy1" });
		expect(mocks.respond).toHaveBeenCalledWith({ inviteId: "i1", action: "accept" });
	});

	it("fails when the accept fails, so nobody lands in a read they are not in", async () => {
		started({ buddyReadId: "br1", inviteId: "i1" });
		mocks.respond.mockRejectedValue(new Error("gone"));
		await expect(startCollectionReadPlace(body)).rejects.toThrow("gone");
	});
});
