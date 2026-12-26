import type { DictionaryLookupResponse } from "@lesefluss/core";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictionaryRow } from "../../../services/db/schema";
import type { OfflineLookup } from "../../../services/dictionaries/lookup";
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
const getDictionaries = vi.hoisted(() => vi.fn(async (): Promise<DictionaryRow[]> => []));
vi.mock("../../../services/db/queries/dictionaries", () => ({ getDictionaries }));
const lookupOffline = vi.hoisted(() =>
	vi.fn<(word: string, dictionaries: readonly DictionaryRow[]) => Promise<OfflineLookup[]>>(),
);
vi.mock("../../../services/dictionaries/lookup", async (importOriginal) => ({
	...(await importOriginal<object>()),
	lookupOffline: (word: string, dictionaries: readonly DictionaryRow[]) =>
		lookupOffline(word, dictionaries),
}));
vi.mock("../../../services/dictionaries/store", () => ({ dictionaryStore: () => ({}) }));
const lookupSettings = vi.hoisted(() => ({
	dictionaryOrder: "",
	wiktionaryEnabled: true,
	wikipediaEnabled: true,
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../../../services/db/hooks/use-settings", () => ({
	settingsHooks: { useSettings: () => ({ data: lookupSettings, isPending: false }) },
}));

const { default: DictionaryModal } = await import("../dictionary-modal");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	lookupWord.mockReset();
	fetchSummary.mockReset();
	openLink.mockReset();
	lookupOffline.mockReset();
	getDictionaries.mockResolvedValue([]);
	lookupSettings.dictionaryOrder = "";
	lookupSettings.wiktionaryEnabled = true;
	lookupSettings.wikipediaEnabled = true;
	navigate.mockReset();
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
	[...document.body.querySelectorAll("button")].find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
	) as HTMLElement | undefined;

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
		expect(drawerText()).toContain("No entry for “Chapter” in Wiktionary or Wikipedia.");
		expect(drawerText()).not.toContain("isn't reachable");
	});

	it("shows the error state, not the not-found message, when the lookup fails", async () => {
		lookupWord.mockRejectedValue(new Error("network"));
		await open("Chapter");
		expect(drawerText()).toContain("Wiktionary isn't reachable right now.");
		expect(drawerText()).toContain("No entry for “Chapter” in Wikipedia.");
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

	it("marks Add to glossary with the glossary's icon, not the header Bookmark's (LESE-416.2)", async () => {
		lookupWord.mockResolvedValue(response({}));
		view = await render(
			<DictionaryModal word="Chapter" lang="en" onClose={() => {}} onAddToGlossary={() => {}} />,
		);
		await flush();
		const icon = document.body.querySelector('button[aria-label="Add to glossary"] svg');
		expect(icon?.classList.contains("lucide-book-marked")).toBe(true);
		expect(icon?.classList.contains("lucide-bookmark")).toBe(false);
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
		expect(drawerText()).toContain("Wikipedia isn't reachable right now.");
		expect(bodyButton("Search Wikipedia")).toBeDefined();
	});

	it("keeps the Wikipedia summary when the dictionary fails", async () => {
		lookupWord.mockRejectedValue(new Error("offline"));
		fetchSummary.mockResolvedValue(ARTICLE);
		await open("Gandalf");
		expect(drawerText()).toContain("Wiktionary isn't reachable right now.");
		expect(drawerText()).toContain("Gandalf is a wizard");
	});

	it("folds every source without an entry into one line, and offers Wikipedia's search instead (LESE-416.2)", async () => {
		lookupWord.mockResolvedValue(response({ entry: null }));
		fetchSummary.mockResolvedValue({ kind: "none" });
		await open("Mirkwoodish");
		expect(document.querySelector('[data-testid="lookup-dictionary"]')).toBeNull();
		expect(document.querySelector('[data-testid="lookup-wikipedia"]')).toBeNull();
		expect(document.querySelector('[data-testid="lookup-no-entry"]')?.textContent).toBe(
			"No entry for “Mirkwoodish” in Wiktionary or Wikipedia.",
		);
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
		expect(before).toContain("h-[min(32rem,70vh)]");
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
		expect(drawerText()).toContain("No entry for “in spite of” in Wiktionary or Wikipedia.");
	});

	it("shows a phrase's own entry, and no other word's that shares its spaceless key", async () => {
		const gloss = { partOfSpeech: "adverb", gloss: "Separately.", example: null };
		lookupWord.mockResolvedValue(
			response({ entry: { word: "apart", lang: "en", senses: [gloss] } }),
		);
		await open("a part");
		expect(drawerText()).not.toContain("Separately.");
		expect(drawerText()).toContain("No entry for “a part” in Wiktionary or Wikipedia.");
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
			expect(drawerText()).toContain("Offline. Wiktionary needs a connection.");
			expect(drawerText()).toContain("Offline. Wikipedia needs a connection.");
		} finally {
			onlineManager.setOnline(true);
		}
	});

	it("opens nothing until Translate is tapped, then the translation of the whole text", async () => {
		await open("the dark tower");
		expect(openLink).not.toHaveBeenCalled();
		await click(bodyButton("Translate") as HTMLElement);
		await vi.waitFor(() => expect(openLink).toHaveBeenCalledOnce());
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

	it("looks nothing up for a passage, offers Translate and Search the web, and no word-only action (LESE-416.2)", async () => {
		view = await render(
			<DictionaryModal
				word="It was a bright cold day in April, and the clocks were striking thirteen"
				lang="en"
				onClose={() => {}}
				onSearch={() => {}}
				onAddToGlossary={() => {}}
			/>,
		);
		await flush();
		expect(lookupWord).not.toHaveBeenCalled();
		expect(fetchSummary).not.toHaveBeenCalled();
		expect(drawerText()).toContain("Translate or search a longer passage");
		expect(bodyButton("Translate")).toBeDefined();
		await click(bodyButton("Search the web") as HTMLElement);
		expect(openLink).toHaveBeenCalledWith(
			expect.stringMatching(/^https:\/\/duckduckgo\.com\/\?q=It%20was/),
		);
		for (const name of ["Search Wikipedia", "Search in book", "Add to glossary"])
			expect(document.body.querySelector(`button[aria-label="${name}"]`)).toBeNull();
	});

	it("turns Web and Wikipedia off while offline, and keeps Translate (LESE-416.2)", async () => {
		const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		try {
			await open("wizard");
			expect((bodyButton("Search the web") as HTMLButtonElement).disabled).toBe(true);
			expect((bodyButton("Search Wikipedia") as HTMLButtonElement).disabled).toBe(true);
			expect((bodyButton("Translate") as HTMLButtonElement).disabled).toBe(false);
		} finally {
			onLine.mockRestore();
		}
	});

	it("leads to the dictionaries settings, and closes on the way (LESE-416.2)", async () => {
		const onClose = vi.fn();
		view = await render(<DictionaryModal word="wizard" lang="en" onClose={onClose} />);
		await flush();
		await click(bodyButton("Manage dictionaries") as HTMLElement);
		expect(onClose).toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/settings/dictionaries" });
	});

	it("keeps Manage dictionaries outside the scrolling answers, always in view (LESE-417)", async () => {
		lookupWord.mockResolvedValue(response({}));
		await open("wizard");
		const manage = bodyButton("Manage dictionaries") as HTMLElement;
		expect(manage.closest('[data-testid="lookup-footer"]')).not.toBeNull();
		expect(manage.closest(".overflow-y-auto")).toBeNull();
	});

	it("asks no Wikipedia when it is turned off in Settings (LESE-416.2)", async () => {
		lookupSettings.wikipediaEnabled = false;
		await open("wizard");
		expect(fetchSummary).not.toHaveBeenCalled();
		expect(document.querySelector('[data-testid="lookup-wikipedia"]')).toBeNull();
		expect(drawerText()).toContain("No entry for “wizard” in Wiktionary.");
		expect(bodyButton("Search Wikipedia")).toBeUndefined();
	});
});

const dictionary = (over: Partial<DictionaryRow>): DictionaryRow => ({
	id: "d1",
	name: "Obst",
	sourceLang: "de",
	sortOrder: 0,
	enabled: true,
	status: "ready",
	wordCount: 3,
	bytes: 100,
	ifoMeta: {
		version: "2.4.2",
		sameTypeSequence: "m",
		author: null,
		description: null,
		website: null,
		date: null,
	},
	files: { dict: "d1.dict", dictzip: false, dictBytes: 20 },
	createdAt: 0,
	wordsKey: 1,
	...over,
});

const APFEL = {
	word: "Apfel",
	lang: "en",
	senses: [{ partOfSpeech: "noun", gloss: "apple", example: null }],
};

const offlineEntry = (parts: OfflineLookup["entries"][number]["parts"], over = {}) => ({
	dictionaryId: "d1",
	failed: false,
	entries: [{ headword: "Apfel", stemmed: false, parts, ...over }],
});

describe("DictionaryModal imported dictionaries (LESE-142.2)", () => {
	beforeEach(() => {
		getDictionaries.mockResolvedValue([dictionary({})]);
		fetchSummary.mockResolvedValue({ kind: "none" });
	});

	it("shows the imported entry under its dictionary's name while offline, and says the online one is offline", async () => {
		onlineManager.setOnline(false);
		try {
			lookupWord.mockRejectedValue(new TypeError("Failed to fetch"));
			fetchSummary.mockRejectedValue(new TypeError("Failed to fetch"));
			lookupOffline.mockResolvedValue([offlineEntry([{ kind: "text", text: "apple" }])]);
			await open("Apfel");
			const section = document.querySelector('[data-testid="lookup-offline-dictionary"]');
			expect(section?.textContent).toContain("Obst");
			expect(section?.textContent).toContain("apple");
			expect(lookupOffline).toHaveBeenCalledWith("Apfel", [expect.objectContaining({ id: "d1" })]);
			const online = document.querySelector('[data-testid="lookup-dictionary"]');
			expect(online?.textContent).toContain("Wiktionary");
			expect(online?.textContent).toContain("Offline. Wiktionary needs a connection.");
		} finally {
			onlineManager.setOnline(true);
		}
	});

	it("titles the online part Wiktionary when nothing is imported too (LESE-416.2)", async () => {
		getDictionaries.mockResolvedValue([]);
		lookupWord.mockResolvedValue(response({ entry: APFEL }));
		await open("Apfel");
		expect(document.querySelector('[data-testid="lookup-offline-dictionary"]')).toBeNull();
		expect(document.querySelector('[data-testid="lookup-dictionary"] h2')?.textContent).toBe(
			"Wiktionary",
		);
		expect(lookupOffline).not.toHaveBeenCalled();
	});

	it("shows an entry's formatting, but no link, image, style or script from it", async () => {
		lookupWord.mockResolvedValue(response({}));
		lookupOffline.mockResolvedValue([
			offlineEntry([
				{
					kind: "markup",
					format: "html",
					text: '<b>apple</b><ol><li>fruit</li></ol><a href="https://evil.example">link</a><img src="x" onerror="window.__hit=1"><script>window.__hit=1</script><style>body{display:none}</style><p style="color:red" onclick="window.__hit=1">tree</p>',
				},
			]),
		]);
		await open("Apfel");
		const section = document.querySelector(
			'[data-testid="lookup-offline-dictionary"]',
		) as HTMLElement;
		expect(section.querySelector("b")?.textContent).toBe("apple");
		expect(section.querySelector("ol li")?.textContent).toBe("fruit");
		expect(section.textContent).toContain("link");
		for (const selector of ["a", "img", "script", "style", "[style]", "[onclick]", "[href]"])
			expect(section.querySelector(selector)).toBeNull();
		expect((window as { __hit?: number }).__hit).toBeUndefined();
	});

	it("shows a long entry in part, and the rest after Show more", async () => {
		lookupWord.mockResolvedValue(response({}));
		const long = `${"a".repeat(20_000)}TAIL`;
		lookupOffline.mockResolvedValue([offlineEntry([{ kind: "text", text: long }])]);
		await open("Apfel");
		expect(drawerText()).not.toContain("TAIL");
		await click(bodyButton("Show more") as HTMLElement);
		expect(drawerText()).toContain("TAIL");
		expect(bodyButton("Show more")).toBeUndefined();
	});

	it("names the word a stem was found for", async () => {
		lookupWord.mockResolvedValue(response({}));
		lookupOffline.mockResolvedValue([
			offlineEntry([{ kind: "text", text: "to go" }], { headword: "walk", stemmed: true }),
		]);
		await open("walked");
		expect(drawerText()).toContain("walked → walk");
	});

	it("holds a loading height in the dictionary's section until its entry is read", async () => {
		lookupWord.mockResolvedValue(response({}));
		let answer: (r: OfflineLookup[]) => void = () => {};
		lookupOffline.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await open("Apfel");
		const section = () =>
			document.querySelector('[data-testid="lookup-offline-dictionary"]') as HTMLElement;
		expect(section().textContent).toContain("Obst");
		expect(section().querySelector(".h-\\[4lh\\]")).not.toBeNull();
		answer([offlineEntry([{ kind: "text", text: "apple" }])]);
		await flush();
		await flush();
		expect(section().textContent).toContain("apple");
	});

	it("says when a dictionary could not be read, and still shows the others", async () => {
		getDictionaries.mockResolvedValue([dictionary({}), dictionary({ id: "d2", name: "Fruit" })]);
		lookupWord.mockResolvedValue(response({}));
		lookupOffline.mockResolvedValue([
			{ dictionaryId: "d1", entries: [], failed: true },
			{ ...offlineEntry([{ kind: "text", text: "apple" }]), dictionaryId: "d2" },
		]);
		await open("Apfel");
		const sections = [
			...document.querySelectorAll('[data-testid="lookup-offline-dictionary"]'),
		].map((s) => s.textContent);
		expect(sections).toEqual([
			"ObstThis dictionary could not be read.",
			expect.stringContaining("Fruit"),
		]);
		expect(sections[1]).toContain("apple");
	});

	const sectionTitles = () =>
		[
			...document.querySelectorAll(
				'[data-testid="lookup-offline-dictionary"] h2, [data-testid="lookup-dictionary"] h2',
			),
		].map((h) => h.textContent);

	it("shows the dictionaries in the order set in Settings, and none that is turned off (LESE-142.3)", async () => {
		getDictionaries.mockResolvedValue([
			dictionary({ sourceLang: null }),
			dictionary({ id: "d2", name: "Fruit", sourceLang: null }),
			dictionary({ id: "d3", name: "Off", sourceLang: null, enabled: false }),
		]);
		lookupSettings.dictionaryOrder = "d2 wiktionary d1 d3";
		lookupWord.mockResolvedValue(response({ entry: APFEL }));
		lookupOffline.mockResolvedValue([]);
		await open("Apfel");
		expect(sectionTitles()).toEqual(["Fruit", "Wiktionary", "Obst"]);
		expect(lookupOffline).toHaveBeenCalledWith("Apfel", [
			expect.objectContaining({ id: "d2" }),
			expect.objectContaining({ id: "d1" }),
		]);
	});

	it("folds an imported dictionary without an entry into the one no-entry line (LESE-416.2)", async () => {
		lookupWord.mockResolvedValue(response({}));
		lookupOffline.mockResolvedValue([{ dictionaryId: "d1", entries: [], failed: false }]);
		await open("Apfel");
		expect(document.querySelector('[data-testid="lookup-offline-dictionary"]')).toBeNull();
		expect(document.querySelector('[data-testid="lookup-no-entry"]')?.textContent).toBe(
			"No entry for “Apfel” in Wiktionary, Obst or Wikipedia.",
		);
	});

	it("asks no Wiktionary when it is turned off (LESE-142.3)", async () => {
		lookupSettings.wiktionaryEnabled = false;
		lookupOffline.mockResolvedValue([]);
		await open("Apfel");
		expect(sectionTitles()).toEqual(["Obst"]);
		expect(lookupWord).not.toHaveBeenCalled();
	});

	it("puts the dictionaries of the book's language first (LESE-142.3)", async () => {
		getDictionaries.mockResolvedValue([
			dictionary({ id: "d1", name: "Deutsch", sourceLang: "de" }),
			dictionary({ id: "d2", name: "English", sourceLang: "en" }),
		]);
		lookupSettings.dictionaryOrder = "d1 d2 wiktionary";
		lookupWord.mockResolvedValue(response({ entry: APFEL }));
		lookupOffline.mockResolvedValue([]);
		await open("Apfel");
		// The drawer opens with lang "en": English and Wiktionary match it, Deutsch does not.
		expect(sectionTitles()).toEqual(["English", "Wiktionary", "Deutsch"]);
	});
});
