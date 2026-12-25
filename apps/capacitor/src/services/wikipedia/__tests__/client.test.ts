import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWikipediaSummary, wikipediaEdition, wikipediaSearchUrl } from "../client";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);
afterEach(() => fetchMock.mockReset());

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("wikipediaEdition", () => {
	it("takes the book's primary language subtag, English otherwise", () => {
		expect(wikipediaEdition("de-AT")).toBe("de");
		expect(wikipediaEdition("pt_BR")).toBe("pt");
		expect(wikipediaEdition(null)).toBe("en");
		expect(wikipediaEdition("x-klingon")).toBe("en");
		expect(wikipediaEdition("evil.example.com/")).toBe("en");
		expect(wikipediaEdition("nb-NO")).toBe("no");
	});
});

describe("fetchWikipediaSummary", () => {
	it("asks the edition's summary path with the title only, without cookies or referrer", async () => {
		fetchMock.mockResolvedValue(
			json(200, {
				type: "standard",
				title: "Minas Tirith",
				titles: { canonical: "Minas_Tirith" },
				extract: "A city.",
			}),
		);
		const result = await fetchWikipediaSummary({ text: "Minas Tirith", edition: "de" });
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://de.wikipedia.org/api/rest_v1/page/summary/Minas_Tirith");
		expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
		expect(result).toEqual({
			kind: "article",
			title: "Minas Tirith",
			extract: "A city.",
			url: "https://de.wikipedia.org/wiki/Minas_Tirith",
		});
	});

	it("keeps a slash or question mark inside the title", async () => {
		fetchMock.mockResolvedValue(json(404, {}));
		await fetchWikipediaSummary({ text: "AC/DC?", edition: "en" });
		expect(fetchMock.mock.calls[0][0]).toBe(
			"https://en.wikipedia.org/api/rest_v1/page/summary/AC%2FDC%3F",
		);
	});

	it("reads no article on a 404 and on an empty extract", async () => {
		fetchMock.mockResolvedValueOnce(json(404, { type: "not_found" }));
		expect(await fetchWikipediaSummary({ text: "Zzyzx", edition: "en" })).toEqual({ kind: "none" });
		fetchMock.mockResolvedValueOnce(json(200, { type: "no-extract", title: "Zzyzx", extract: "" }));
		expect(await fetchWikipediaSummary({ text: "Zzyzx", edition: "en" })).toEqual({ kind: "none" });
	});

	it("reads no article when the text is no valid title", async () => {
		fetchMock.mockResolvedValue(json(400, { type: "invalid-title" }));
		expect(await fetchWikipediaSummary({ text: "Smith [1", edition: "en" })).toEqual({
			kind: "none",
		});
	});

	it("tells a disambiguation page apart from an article", async () => {
		fetchMock.mockResolvedValue(
			json(200, { type: "disambiguation", title: "Mercury", extract: "Mercury may refer to:" }),
		);
		expect(await fetchWikipediaSummary({ text: "Mercury", edition: "en" })).toEqual({
			kind: "ambiguous",
			title: "Mercury",
			url: "https://en.wikipedia.org/wiki/Mercury",
		});
	});

	it("throws on a server error, so the drawer can say Wikipedia was not reached", async () => {
		fetchMock.mockResolvedValue(json(503, {}));
		await expect(fetchWikipediaSummary({ text: "x", edition: "en" })).rejects.toThrow();
	});
});

describe("wikipediaSearchUrl", () => {
	it("searches the edition for the text", () => {
		expect(wikipediaSearchUrl("fr", "la belle époque")).toBe(
			"https://fr.wikipedia.org/w/index.php?search=la%20belle%20%C3%A9poque",
		);
	});
});
