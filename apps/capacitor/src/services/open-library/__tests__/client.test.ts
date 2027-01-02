import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	fetchOpenLibraryCover,
	fetchOpenLibraryDescription,
	OpenLibraryBusyError,
	searchOpenLibrary,
} from "../client";

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown, status = 200) =>
	fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
	vi.unstubAllGlobals();
	fetchMock.mockReset();
});

describe("the search", () => {
	it("sends the query alone: no cookies, no referrer, no headers", async () => {
		answer({ docs: [] });
		await searchOpenLibrary("Dune Frank Herbert");
		const [url, init] = fetchMock.mock.calls[0];
		expect(new URL(String(url)).searchParams.get("q")).toBe("Dune Frank Herbert");
		expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
		expect(init?.headers).toBeUndefined();
	});

	it("reads a match and its best edition, and skips what is no work", async () => {
		answer({
			docs: [
				{
					key: "/works/OL45804W",
					title: "The Trial",
					author_name: ["Franz Kafka"],
					first_publish_year: 1925,
					cover_i: -1,
					editions: { docs: [{ title: "Der Prozess", cover_i: 77 }] },
				},
				{ key: "/works/OL1W/../../evil", title: "No work" },
				{ key: "/works/OL2W", title: "Bare" },
			],
		});
		expect(await searchOpenLibrary("kafka")).toEqual([
			{
				workId: "OL45804W",
				title: "The Trial",
				authors: ["Franz Kafka"],
				year: 1925,
				coverId: null,
				edition: { title: "Der Prozess", coverId: 77 },
			},
			{ workId: "OL2W", title: "Bare", authors: [], year: null, coverId: null, edition: null },
		]);
	});

	it("tells a refused query, a busy service and a failure apart", async () => {
		answer({}, 422);
		expect(await searchOpenLibrary("x")).toEqual([]);
		for (const status of [429, 503]) {
			answer({}, status);
			await expect(searchOpenLibrary("dune")).rejects.toBeInstanceOf(OpenLibraryBusyError);
		}
		answer({}, 500);
		await expect(searchOpenLibrary("dune")).rejects.not.toBeInstanceOf(OpenLibraryBusyError);
	});
});

describe("a work's description", () => {
	it.each([
		[{ description: "Plain" }, "Plain"],
		[{ description: { type: "/type/text", value: "Typed" } }, "Typed"],
		[{ title: "None" }, null],
	])("%j", async (body, text) => {
		answer(body);
		expect(await fetchOpenLibraryDescription("OL1W")).toBe(text);
	});
});

describe("a cover", () => {
	it("is asked for by its id and size, and null when there is none", async () => {
		fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
		expect(await fetchOpenLibraryCover(77, "L")).toBeNull();
		expect(fetchMock.mock.calls[0][0]).toBe(
			"https://covers.openlibrary.org/b/id/77-L.jpg?default=false",
		);
	});

	it("has one type when Android's WebView gives it twice", async () => {
		const image = new Blob([new Uint8Array([255, 216])], { type: "image/jpeg, image/jpeg" });
		fetchMock.mockResolvedValueOnce({ ok: true, status: 200, blob: async () => image } as Response);
		const cover = await fetchOpenLibraryCover(77, "M");
		expect(cover?.type).toBe("image/jpeg");
		expect(cover?.size).toBe(2);
	});
});
