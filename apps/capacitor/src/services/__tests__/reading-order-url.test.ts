import { describe, expect, it, vi } from "vitest";

const authedFetch = vi.fn();
vi.mock("../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../authed-fetch")>()),
	authedFetch: (path: string, options: unknown) => authedFetch(path, options),
}));
vi.mock("../db/queries", () => ({ queries: {} }));
vi.mock("../series-collections", () => ({ scheduleCollectionReconcile: vi.fn() }));

const { AuthedFetchError } = await import("../authed-fetch");
const { fetchReadingOrderUrl } = await import("../reading-list-import");

describe("fetchReadingOrderUrl", () => {
	it("asks the server for the page and parses its lines like pasted text", async () => {
		authedFetch.mockResolvedValueOnce(
			Response.json({
				name: "Hickman",
				lines: ["Secret Warriors #1 (2009)", "Infinity (Event)", "a note"],
			}),
		);
		const list = await fetchReadingOrderUrl("https://comicbookreadingorders.com/x/");
		expect(authedFetch).toHaveBeenCalledWith("/api/import/reading-order", {
			method: "POST",
			body: JSON.stringify({ url: "https://comicbookreadingorders.com/x/" }),
		});
		expect(list.name).toBe("Hickman");
		expect(list.entries.map((entry) => entry.title)).toEqual([
			"Secret Warriors #1 (2009)",
			"Infinity (Event)",
		]);
		expect(list.unparsed).toEqual([{ lineNo: 3, text: "a note" }]);
	});

	it.each([
		[400, { error: "HOST_NOT_ALLOWED" }, "READING_ORDER_HOST_NOT_ALLOWED"],
		[504, { error: "TIMEOUT" }, "READING_ORDER_TIMEOUT"],
		[429, { error: "Too many requests" }, "READING_ORDER_RATE_LIMITED"],
	])("names a %i refusal", async (status, body, code) => {
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(status, JSON.stringify(body), body));
		await expect(fetchReadingOrderUrl("https://comicbookreadingorders.com/x/")).rejects.toThrow(
			code,
		);
	});

	it("passes on what it cannot name", async () => {
		authedFetch.mockRejectedValueOnce(new AuthedFetchError(500, "", null));
		await expect(fetchReadingOrderUrl("https://comicbookreadingorders.com/x/")).rejects.toThrow(
			"Request failed (500)",
		);
	});
});
