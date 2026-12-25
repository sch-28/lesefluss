import type { DictionaryLookupResponse } from "@lesefluss/core";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WikipediaSummary } from "../../../services/wikipedia/client";
import { click, flush, type Rendered, render } from "../../../test/render";

const lookupWord = vi.fn<(params: { word: string }) => Promise<DictionaryLookupResponse>>();
vi.mock("../../../services/dictionary/client", () => ({
	lookupWord: (params: { word: string }) => lookupWord(params),
}));
const fetchSummary =
	vi.fn<(params: { text: string; edition: string }) => Promise<WikipediaSummary>>();
vi.mock("../../../services/wikipedia/client", async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchWikipediaSummary: (params: { text: string; edition: string }) => fetchSummary(params),
}));
const openLink = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/open-link", () => ({ openLink }));

const { default: DictionaryModal } = await import("../dictionary-modal");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	lookupWord.mockReset();
	fetchSummary.mockReset();
	openLink.mockReset();
});

const response = (over: Partial<DictionaryLookupResponse>): DictionaryLookupResponse => ({
	query: "paragraphs",
	requested: "en",
	chain: ["en"],
	entry: null,
	lemma: null,
	attribution: { source: "Wiktionary", license: "CC BY-SA 4.0", url: "https://example.org" },
	...over,
});

/** The drawer portals out of the render container, so read the whole document. */
const drawerText = () => (document.body.textContent ?? "").replace(/\s+/g, " ");

async function open(word: string) {
	view = await render(<DictionaryModal word={word} lang="en" onClose={() => {}} />);
	await flush();
	await flush();
}

const bodyButton = (name: string) =>
	[...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) as
		| HTMLElement
		| undefined;

const ARTICLE: WikipediaSummary = {
	kind: "article",
	title: "Gandalf",
	extract: "Gandalf is a wizard in Tolkien's legendarium.",
	url: "https://en.wikipedia.org/wiki/Gandalf",
};

describe("DictionaryModal", () => {
	// A Wikipedia answer is beside the point in the dictionary's own tests.
	beforeEach(() => fetchSummary.mockResolvedValue({ kind: "none" }));

	it("shows the lemma line above the definition for an inflected form", async () => {
		lookupWord.mockResolvedValue(
			response({
				lemma: { from: "paragraphs", note: "plural of paragraph" },
				entry: {
					word: "paragraph",
					lang: "en",
					senses: [{ partOfSpeech: "noun", gloss: "A passage of text.", example: null }],
				},
			}),
		);
		await open("paragraphs");
		const text = drawerText();
		expect(text).toContain("paragraphs → paragraph");
		expect(text).toContain("plural of paragraph");
		expect(text.indexOf("plural of paragraph")).toBeLessThan(text.indexOf("A passage of text."));
	});

	it("shows the not-found message, not the error state, for a word no dictionary has", async () => {
		lookupWord.mockResolvedValue(response({ entry: null }));
		await open("Chapter");
		expect(drawerText()).toContain("No definition found for “Chapter”.");
		expect(drawerText()).not.toContain("Could not load definition");
	});

	it("shows the error state, not the not-found message, when the lookup fails", async () => {
		lookupWord.mockRejectedValue(new Error("network"));
		await open("Chapter");
		expect(drawerText()).toContain("Could not load definition");
		expect(drawerText()).not.toContain("No definition found");
	});

	it("gives its icon buttons a tooltip with their name, as the reader's other buttons have (LESE-310)", async () => {
		lookupWord.mockResolvedValue(response({}));
		view = await render(
			<DictionaryModal
				word="Chapter"
				lang="en"
				onClose={() => {}}
				onSearch={() => {}}
				onAddToGlossary={() => {}}
			/>,
		);
		await flush();
		for (const name of ["Search in book", "Add to glossary"]) {
			expect(
				document.body.querySelector(`button[aria-label="${name}"]`)?.getAttribute("title"),
			).toBe(name);
		}
	});
});

describe("DictionaryModal Wikipedia (LESE-132)", () => {
	it("shows the article's summary under the dictionary entry, with a link to the full article", async () => {
		lookupWord.mockResolvedValue(
			response({
				entry: {
					word: "Gandalf",
					lang: "en",
					senses: [{ partOfSpeech: "name", gloss: "A wizard.", example: null }],
				},
			}),
		);
		fetchSummary.mockResolvedValue(ARTICLE);
		await open("Gandalf");
		const text = drawerText();
		expect(text.indexOf("A wizard.")).toBeGreaterThan(-1);
		expect(text.indexOf("Gandalf is a wizard")).toBeGreaterThan(text.indexOf("A wizard."));
		expect(fetchSummary).toHaveBeenCalledWith(
			expect.objectContaining({ text: "Gandalf", edition: "en" }),
		);
		await click(bodyButton("Read on Wikipedia") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith("https://en.wikipedia.org/wiki/Gandalf");
	});

	it("keeps the definition when Wikipedia fails, and says so in its own part", async () => {
		lookupWord.mockResolvedValue(
			response({
				entry: {
					word: "wizard",
					lang: "en",
					senses: [{ partOfSpeech: "noun", gloss: "A magician.", example: null }],
				},
			}),
		);
		fetchSummary.mockRejectedValue(new TypeError("Failed to fetch"));
		await open("wizard");
		expect(drawerText()).toContain("A magician.");
		expect(drawerText()).toContain("Could not reach Wikipedia");
		expect(bodyButton("Search Wikipedia")).toBeDefined();
	});

	it("keeps the Wikipedia summary when the dictionary fails", async () => {
		lookupWord.mockRejectedValue(new Error("offline"));
		fetchSummary.mockResolvedValue(ARTICLE);
		await open("Gandalf");
		expect(drawerText()).toContain("Could not load definition");
		expect(drawerText()).toContain("Gandalf is a wizard");
	});

	it("says when there is no article, and offers Wikipedia's search instead", async () => {
		lookupWord.mockResolvedValue(response({}));
		fetchSummary.mockResolvedValue({ kind: "none" });
		await open("Mirkwoodish");
		expect(drawerText()).toContain("No article for “Mirkwoodish”.");
		await click(bodyButton("Search Wikipedia") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith(
			"https://en.wikipedia.org/w/index.php?search=Mirkwoodish",
		);
	});

	it("links a page of several meanings as such, and offers no link without an article", async () => {
		lookupWord.mockResolvedValue(response({}));
		fetchSummary.mockResolvedValue({
			kind: "ambiguous",
			title: "Mercury",
			url: "https://en.wikipedia.org/wiki/Mercury",
		});
		await open("Mercury");
		expect(bodyButton("Read on Wikipedia")).toBeUndefined();
		await click(bodyButton("See the meanings on Wikipedia") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith("https://en.wikipedia.org/wiki/Mercury");

		view?.unmount();
		fetchSummary.mockResolvedValue({ kind: "none" });
		await open("Mirkwoodish");
		expect(bodyButton("Read on Wikipedia")).toBeUndefined();
	});

	it("keeps the Wikipedia part one height from loading to answer, so the drawer does not jump", async () => {
		lookupWord.mockResolvedValue(response({}));
		let answer: (summary: WikipediaSummary) => void = () => {};
		fetchSummary.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await open("Gandalf");
		const section = () => document.querySelector('[data-testid="lookup-wikipedia"]') as HTMLElement;
		const box = () =>
			section().querySelector(".min-h-\\[calc\\(5lh\\+0\\.5rem\\)\\]") as HTMLElement;
		expect(box().querySelector(".animate-spin")).not.toBeNull();
		answer(ARTICLE);
		await flush();
		await flush();
		expect(box().querySelector(".line-clamp-4")?.textContent).toContain("Gandalf is a wizard");
		expect(box().querySelector('[data-testid="lookup-wikipedia-link"]')?.className).toContain(
			"h-[1lh]",
		);
	});

	it("puts the several-meanings link right under its note", async () => {
		lookupWord.mockResolvedValue(response({}));
		fetchSummary.mockResolvedValue({
			kind: "ambiguous",
			title: "Mercury",
			url: "https://en.wikipedia.org/wiki/Mercury",
		});
		await open("Mercury");
		const note = [...document.querySelectorAll('[data-testid="lookup-wikipedia"] p')].find((p) =>
			p.textContent?.includes("has several meanings"),
		) as HTMLElement;
		expect(note.nextElementSibling?.getAttribute("data-testid")).toBe("lookup-wikipedia-link");
	});

	it("opens a lookup at a fixed height, so the dictionary's answer never moves the drawer", async () => {
		let answer: (r: DictionaryLookupResponse) => void = () => {};
		lookupWord.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		fetchSummary.mockResolvedValue({ kind: "none" });
		await open("wizard");
		const drawer = () => document.querySelector('[data-testid="lookup-drawer"]') as HTMLElement;
		const before = drawer().className;
		expect(before).toContain("h-[min(36rem,85vh)]");
		answer(
			response({
				entry: {
					word: "wizard",
					lang: "en",
					senses: [{ partOfSpeech: "noun", gloss: "A magician.", example: null }],
				},
			}),
		);
		await flush();
		await flush();
		expect(drawerText()).toContain("A magician.");
		expect(drawer().className).toBe(before);
	});

	it("asks the edition of the book's language", async () => {
		lookupWord.mockResolvedValue(response({}));
		fetchSummary.mockResolvedValue({ kind: "none" });
		view = await render(<DictionaryModal word="Baum" lang="de-AT" onClose={() => {}} />);
		await flush();
		expect(fetchSummary).toHaveBeenCalledWith(expect.objectContaining({ edition: "de" }));
	});
});

describe("DictionaryModal selection actions (LESE-292)", () => {
	beforeEach(() => {
		lookupWord.mockResolvedValue(response({}));
		fetchSummary.mockResolvedValue({ kind: "none" });
	});

	it("looks a phrase up whole, and says plainly when nothing is found", async () => {
		await open("in spite of");
		expect(lookupWord).toHaveBeenCalledWith(expect.objectContaining({ word: "in spite of" }));
		expect(fetchSummary).toHaveBeenCalledWith(expect.objectContaining({ text: "in spite of" }));
		expect(drawerText()).toContain("No definition found for “in spite of”.");
	});

	it("shows a phrase's own entry, and no other word's that shares its spaceless key", async () => {
		const gloss = { partOfSpeech: "adverb", gloss: "Separately.", example: null };
		lookupWord.mockResolvedValue(
			response({ entry: { word: "apart", lang: "en", senses: [gloss] } }),
		);
		await open("a part");
		expect(drawerText()).not.toContain("Separately.");
		expect(drawerText()).toContain("No definition found for “a part”.");
		view?.unmount();
		lookupWord.mockResolvedValue(
			response({ entry: { word: "in spite of", lang: "en", senses: [gloss] } }),
		);
		await open("In spite of");
		expect(drawerText()).toContain("Separately.");
	});

	it("says it is offline at once, not a spinner that waits for the network", async () => {
		onlineManager.setOnline(false);
		try {
			lookupWord.mockRejectedValue(new TypeError("Failed to fetch"));
			fetchSummary.mockRejectedValue(new TypeError("Failed to fetch"));
			await open("wizard");
			expect(drawerText()).toContain("Could not load definition");
			expect(drawerText()).toContain("Could not reach Wikipedia");
		} finally {
			onlineManager.setOnline(true);
		}
	});

	it("opens nothing until Translate is tapped, then the translation of the whole text", async () => {
		await open("the dark tower");
		expect(openLink).not.toHaveBeenCalled();
		await click(bodyButton("Translate") as HTMLElement);
		expect(openLink).toHaveBeenCalledOnce();
		const url = new URL(openLink.mock.calls[0][0]);
		expect(url.host).toBe("translate.google.com");
		expect(url.searchParams.get("text")).toBe("the dark tower");
	});

	it("searches the web for the text", async () => {
		await open("the dark tower");
		await click(bodyButton("Search the web") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith("https://duckduckgo.com/?q=the%20dark%20tower");
	});

	it("looks up a phrase of six words, and nothing longer", async () => {
		await open("one two three four five six");
		expect(lookupWord).toHaveBeenCalledOnce();
		view?.unmount();
		lookupWord.mockClear();
		await open("one two three four five six seven");
		expect(lookupWord).not.toHaveBeenCalled();
	});

	it("looks nothing up for a passage, and still offers Translate and Search the web", async () => {
		await open("It was a bright cold day in April, and the clocks were striking thirteen");
		expect(lookupWord).not.toHaveBeenCalled();
		expect(fetchSummary).not.toHaveBeenCalled();
		expect(drawerText()).toContain("Translate or search a longer passage");
		expect(bodyButton("Translate")).toBeDefined();
		expect(bodyButton("Search the web")).toBeDefined();
		await click(bodyButton("Search Wikipedia") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith(
			expect.stringMatching(/^https:\/\/en\.wikipedia\.org\/w\/index\.php\?search=It%20was/),
		);
	});
});
