import { describe, expect, it } from "vitest";
import { statsCardData } from "../card-data";
import { drawShareCard, isLocalImage, type ShareCardData } from "../render";

type Call = { name: string; args: unknown[]; font?: unknown };

function fontSize(font: unknown): number {
	return Number(/(\d+)px/.exec(String(font ?? ""))?.[1] ?? 33);
}

/** A 2D context that records what is drawn; `filter` is left out to stand for a WebView without it. */
function recordingCtx({
	hasFilter,
	isSized = false,
	em = 0.6,
}: {
	hasFilter: boolean;
	isSized?: boolean;
	/** Width of one character in ems when `isSized`. */
	em?: number;
}) {
	const calls: Call[] = [];
	const filters: string[] = [];
	const gradient = { addColorStop: () => {} };
	const target: Record<string, unknown> = {
		// Sized by the current font when asked, so fitting code sees text shrink with it.
		measureText: (text: string) => ({
			width: isSized ? text.length * fontSize(target.font) * em : text.length * 20,
		}),
		createLinearGradient: () => gradient,
	};
	if (hasFilter) target.filter = "none";
	const ctx = new Proxy(target, {
		get(obj, key: string) {
			if (key in obj) return obj[key];
			return (...args: unknown[]) => calls.push({ name: key, args, font: obj.font });
		},
		set(obj, key: string, value) {
			if (key === "filter") filters.push(value);
			obj[key] = value;
			return true;
		},
	});
	const drawn = () =>
		calls
			.filter((c) => c.name === "fillText")
			.map((c) => ({ text: String(c.args[0]), font: String(c.font) }));
	const texts = () => calls.filter((c) => c.name === "fillText").map((c) => String(c.args[0]));
	return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, filters, texts, drawn };
}

const cover = { naturalWidth: 400, naturalHeight: 600 } as unknown as CanvasImageSource;

const finished: ShareCardData = {
	kind: "book",
	kicker: "Finished · Nov 2026",
	title: "Morning Star",
	author: "Pierce Brown",
	cover: "data:image/png;base64,AA",
	tiles: [
		{ label: "Time", value: "11h 20m" },
		{ label: "wpm", value: "262" },
		{ label: "Days", value: "18" },
		{ label: "Words", value: "176k" },
	],
	handle: "jan",
};

describe("drawShareCard", () => {
	it("draws the cover, the title and every stat, with the handle", () => {
		const r = recordingCtx({ hasFilter: true });
		drawShareCard(r.ctx, finished, { format: "story", showHandle: true }, { cover, covers: [] });
		const texts = r.texts();
		expect(texts).toEqual(
			expect.arrayContaining(["FINISHED · NOV 2026", "Morning Star", "Pierce Brown"]),
		);
		expect(texts).toEqual(expect.arrayContaining(["11h 20m", "262", "18", "176k", "TIME", "WPM"]));
		expect(texts).toContain("@jan");
		// Backdrop and the cover itself.
		expect(r.calls.filter((c) => c.name === "drawImage")).toHaveLength(2);
		expect(r.filters.some((f) => f.startsWith("blur("))).toBe(true);
	});

	it("leaves the handle off when the reader hides it", () => {
		const r = recordingCtx({ hasFilter: true });
		drawShareCard(r.ctx, finished, { format: "square", showHandle: false }, { cover, covers: [] });
		expect(r.texts()).not.toContain("@jan");
		expect(r.texts()).toContain("lesefluss");
	});

	it("darkens an unblurred cover where the canvas has no filter", () => {
		const r = recordingCtx({ hasFilter: false });
		drawShareCard(r.ctx, finished, { format: "story", showHandle: true }, { cover, covers: [] });
		expect(r.filters).toEqual([]);
		expect(r.calls.filter((c) => c.name === "drawImage")).toHaveLength(2);
	});

	it("draws a generated cover with the title when there is no cover art", () => {
		const r = recordingCtx({ hasFilter: true });
		drawShareCard(
			r.ctx,
			finished,
			{ format: "story", showHandle: true },
			{ cover: null, covers: [] },
		);
		expect(r.calls.some((c) => c.name === "drawImage")).toBe(false);
		// Once on the generated cover, once under it.
		expect(r.texts().filter((t) => t === "Morning Star").length).toBeGreaterThanOrEqual(2);
	});

	it("draws a speed card's hero, trend and tiles over a wall of covers", () => {
		const r = recordingCtx({ hasFilter: true });
		const speed: ShareCardData = {
			kind: "speed",
			kicker: "Reading speed · 2026",
			covers: [],
			heroes: [{ label: "wpm", value: "262", delta: "+31" }],
			trend: [230, 241, 250, 262],
			tiles: [
				{ label: "Read", value: "21h" },
				{ label: "Books", value: "7" },
				{ label: "Words", value: "312k" },
			],
			handle: null,
		};
		drawShareCard(
			r.ctx,
			speed,
			{ format: "story", showHandle: true },
			{ cover: null, covers: [cover, cover] },
		);
		expect(r.texts()).toEqual(
			expect.arrayContaining(["262", "+31", "21h", "7", "312k", "READING SPEED · 2026"]),
		);
		expect(r.calls.filter((c) => c.name === "drawImage").length).toBeGreaterThan(10);
	});

	it("draws a coverless wall without the kicker or any seed text on its tiles", () => {
		const r = recordingCtx({ hasFilter: true });
		const speed: ShareCardData = {
			kind: "speed",
			kicker: "Reading speed · 2026",
			covers: [],
			heroes: [{ label: "wpm", value: "262" }],
			trend: [],
			tiles: [{ label: "Read", value: "21h" }],
			handle: null,
		};
		drawShareCard(
			r.ctx,
			speed,
			{ format: "square", showHandle: false },
			{ cover: null, covers: [] },
		);
		const texts = r.texts();
		expect(texts.filter((t) => t.toUpperCase().includes("READING SPEED"))).toEqual([
			"READING SPEED · 2026",
		]);
		expect(texts.some((t) => /2026\d/.test(t))).toBe(false);
	});
});

describe("stats card labels", () => {
	const keys = [
		"booksFinished",
		"wordsRead",
		"readingTime",
		"readingSpeed",
		"currentStreak",
	] as const;

	it("draws every label whole in Story and Square with one to five stats", () => {
		for (let n = 1; n <= keys.length; n++) {
			const card = statsCardData({
				stats: keys.slice(0, n),
				totals: { minutes: 955, words: 273_000, booksFinished: 12 },
				readingWpm: 318,
				currentStreakDays: 12,
				titles: [],
				kicker: "Reading · 2026",
			});
			if (card?.kind !== "stats") throw new Error("expected a stats card");
			for (const format of ["story", "square"] as const) {
				// Wide caps with letter spacing: a pessimistic stand-in for the real font.
				const r = recordingCtx({ hasFilter: true, isSized: true, em: 0.8 });
				drawShareCard(r.ctx, card, { format, showHandle: false }, { cover: null, covers: [] });
				const texts = r.texts();
				for (const tile of card.tiles) expect(texts).toContain(tile.label.toUpperCase());
				expect(texts.filter((t) => t.endsWith("…"))).toEqual([]);
			}
		}
	});
});

describe("quote wrapping", () => {
	const quoteOf = (quote: string): ShareCardData => ({
		kind: "quote",
		kicker: "Highlight",
		quote,
		note: null,
		title: "Book",
		author: null,
		cover: null,
	});
	const drawnQuoteLines = (quote: string, format: "story" | "square") => {
		const r = recordingCtx({ hasFilter: true, isSized: true });
		drawShareCard(
			r.ctx,
			quoteOf(quote),
			{ format, showHandle: false },
			{ cover: null, covers: [] },
		);
		return r.drawn().filter((d) => d.font.includes("Georgia") && d.font.startsWith("500"));
	};

	it("wraps text without spaces across lines instead of cutting one line", () => {
		const cases = [
			"吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。",
			"ผมชอบอ่านหนังสือมากเพราะหนังสือช่วยให้ผมได้เรียนรู้สิ่งใหม่ๆทุกวันและทำให้ผมมีความสุข",
			`See https://example.com/${"a-very-long-path-segment/".repeat(8)}end`,
		];
		for (const quote of cases) {
			for (const format of ["story", "square"] as const) {
				const lines = drawnQuoteLines(quote, format);
				expect(lines.length).toBeGreaterThan(1);
				expect(
					lines
						.map((l) => l.text)
						.join("")
						.replace(/\s/g, ""),
				).toBe(quote.replace(/\s/g, ""));
			}
		}
	});

	it("a long run without spaces does not shrink a quote (LESE-432.11)", () => {
		const sizeOf = (quote: string) => drawnQuoteLines(quote, "story")[0]?.font;
		const spaced = "Die Katze schlief.";
		expect(sizeOf(`猫。 ${"吾輩は猫である".repeat(5)}`)).toBe(sizeOf(spaced));
	});

	it("shrinks a quote with a long word rather than break the word", () => {
		const word = "Geschwindigkeitsbegrenzungsüberschreitung";
		for (const format of ["story", "square"] as const) {
			const lines = drawnQuoteLines(`Ein ${word} kam heute.`, format).map((l) => l.text);
			expect(lines.some((l) => l.split(" ").includes(word))).toBe(true);
		}
	});
});

describe("isLocalImage", () => {
	it("only lets data and blob images onto the canvas", () => {
		expect(isLocalImage("data:image/jpeg;base64,AA")).toBe(true);
		expect(isLocalImage("blob:https://app/1")).toBe(true);
		expect(isLocalImage("https://covers.example/1.jpg")).toBe(false);
		expect(isLocalImage(null)).toBe(false);
	});

	it("draws a quote card with attribution, the note only when given, and never a handle", () => {
		const quote: ShareCardData = {
			kind: "quote",
			kicker: "Highlight",
			quote: "The measure of a man is what he does with power.",
			note: "Reminds me of Plato",
			title: "Morning Star",
			author: "Pierce Brown",
			cover: null,
		};
		for (const format of ["story", "square"] as const) {
			const r = recordingCtx({ hasFilter: true });
			drawShareCard(r.ctx, quote, { format, showHandle: true }, { cover: null, covers: [] });
			const text = r.texts().join(" ");
			expect(text).toContain("Morning Star");
			expect(text).toContain("Pierce Brown");
			expect(text).toContain("measure");
			expect(text).toContain("MY NOTE");
			expect(text).not.toContain("@");
		}
		const bare = recordingCtx({ hasFilter: true });
		drawShareCard(
			bare.ctx,
			{ ...quote, note: null },
			{ format: "story", showHandle: true },
			{ cover: null, covers: [] },
		);
		expect(bare.texts().join(" ")).not.toContain("MY NOTE");
	});

	it("draws a stats card from generated tiles only, with titles only when given", () => {
		const stats: ShareCardData = {
			kind: "stats",
			kicker: "2026 in reading",
			hero: { label: "Books finished", value: "42" },
			tiles: [
				{ label: "Words", value: "1.2M" },
				{ label: "Reading time", value: "5h 20m" },
			],
			titles: [],
		};
		const r = recordingCtx({ hasFilter: true });
		drawShareCard(r.ctx, stats, { format: "story", showHandle: true }, { cover, covers: [cover] });
		expect(r.texts()).toEqual(
			expect.arrayContaining(["2026 IN READING", "42", "BOOKS FINISHED", "1.2M", "5h 20m"]),
		);
		expect(r.texts().join(" ")).not.toContain("LAST FINISHED");
		expect(r.calls.filter((c) => c.name === "drawImage")).toHaveLength(0);

		const titled = recordingCtx({ hasFilter: true });
		drawShareCard(
			titled.ctx,
			{ ...stats, titles: ["Dune", "Emma"] },
			{ format: "square", showHandle: true },
			{ cover: null, covers: [] },
		);
		expect(titled.texts().join(" ")).toContain("LAST FINISHED");
		expect(titled.texts().join(" ")).toContain("Dune");
	});
});
