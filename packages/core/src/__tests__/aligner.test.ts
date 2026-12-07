import { describe, expect, it } from "vitest";
import { alignTexts, alignWordLists } from "../aligner";
import { BookRevisionMapSchema, type EqualRun, translateWordPosition } from "../book-revisions";
import { WordIndex } from "../word-index";

const words = (text: string, version: 1 | 2 = 1) =>
	WordIndex.build(text, version)
		.listEntries()
		.map((e) => e.word);

function mapped(runs: EqualRun[], from: number): number | null {
	const hit = translateWordPosition(runs, from);
	return hit.exact ? hit.position : null;
}

/** Every exact pair the runs make, as old word -> new word. */
function pairs(a: string[], b: string[], runs: EqualRun[]): string[] {
	return runs.flatMap((r) =>
		Array.from({ length: r.length }, (_, k) => `${a[r.from + k]}>${b[r.to + k]}`),
	);
}

function expectValidMap(runs: EqualRun[], wordsA: number, wordsB: number) {
	expect(BookRevisionMapSchema.safeParse({ fromRev: 1, runs }).success).toBe(true);
	let endA = 0;
	let endB = 0;
	for (const run of runs) {
		expect(run.from).toBeGreaterThanOrEqual(endA);
		expect(run.to).toBeGreaterThanOrEqual(endB);
		endA = run.from + run.length;
		endB = run.to + run.length;
	}
	expect(endA).toBeLessThanOrEqual(wordsA);
	expect(endB).toBeLessThanOrEqual(wordsB);
}

const PROSE =
	"It was late in the evening when the letter came. She read it twice by the window, " +
	"folded it once, and put it into the drawer with the others. Nobody in the house knew " +
	"who had written it, and nobody asked. The rain kept on until morning.";

describe("alignTexts", () => {
	it("maps an identical text as one run", () => {
		const result = alignTexts({ text: PROSE }, { text: PROSE });
		expect(result.ok && result.runs).toEqual([{ from: 0, to: 0, length: words(PROSE).length }]);
	});

	it("shifts past an injected chapter heading", () => {
		const revised = `# Chapter One\n\n${PROSE}`;
		const result = alignTexts({ text: PROSE }, { text: revised });
		if (!result.ok) throw new Error(result.message);
		const heading = words(revised).length - words(PROSE).length;
		expect(result.runs).toEqual([{ from: 0, to: heading, length: words(PROSE).length }]);
	});

	it("pairs a glued word with its split halves and keeps the rest exact", () => {
		const a = words("he was right,and the letter was not there");
		const b = words("he was right, and the letter was not there");
		const result = alignWordLists(a, b);
		if (!result.ok) throw new Error(result.message);
		expect(pairs(a, b, result.runs)).toEqual([
			"he>he",
			"was>was",
			"right,and>right,",
			"the>the",
			"letter>letter",
			"was>was",
			"not>not",
			"there>there",
		]);
	});

	it("pairs split words the other way round", () => {
		const a = words("over the hill side we went home");
		const b = words("over the hillside we went home");
		const result = alignWordLists(a, b);
		if (!result.ok) throw new Error(result.message);
		expect(pairs(a, b, result.runs)).toContain("hill>hillside");
		expect(mapped(result.runs, a.indexOf("we"))).toBe(b.indexOf("we"));
	});

	it("leaves a caption only the original has unmatched", () => {
		const original = PROSE.replace("drawer", "drawer. Figure 3: a drawer full of letters. With");
		const result = alignTexts({ text: original }, { text: PROSE });
		if (!result.ok) throw new Error(result.message);
		const a = words(original);
		const b = words(PROSE);
		expect(mapped(result.runs, a.indexOf("Figure"))).toBeNull();
		expect(mapped(result.runs, a.indexOf("rain"))).toBe(b.indexOf("rain"));
	});

	it("aligns a text tokenized with v1 to the same text tokenized with v2", () => {
		const text = `# Café\n\nnaïve, déjà vu. ${PROSE} Привет, мир! The end.`;
		const v1 = words(text, 1);
		const v2 = words(text, 2);
		expect(v1.length).not.toBe(v2.length);
		const result = alignTexts({ text, tokenizerVersion: 1 }, { text, tokenizerVersion: 2 });
		if (!result.ok) throw new Error(result.message);
		expect(mapped(result.runs, v1.indexOf("Café"))).toBe(v2.indexOf("Café"));
		expect(mapped(result.runs, v1.indexOf("rain"))).toBe(v2.indexOf("rain"));
		expect(mapped(result.runs, v1.lastIndexOf("end."))).toBe(v2.lastIndexOf("end."));
	});

	it("aligns a Vietnamese text tokenized with v1, whose letters it drops, to its v2 tokens", () => {
		const sentences = [
			"Người Việt sống ở đất nước này từ rất lâu đời.",
			"Họ trồng lúa nước và đánh cá trên những dòng sông lớn.",
			"Mỗi buổi sáng, bà tôi dậy sớm nấu cơm cho cả nhà.",
			"Trời mưa suốt ba ngày liền, đường làng ngập nước.",
			"Cậu bé đứng bên cửa sổ nhìn những giọt mưa rơi.",
			"Ông lão kể chuyện cổ tích về một con rồng vàng.",
			"Chợ phiên đông người, tiếng rao vang khắp nơi.",
			"Chúng tôi đi bộ qua cánh đồng đến trường học.",
			"Mẹ dặn tôi phải về nhà trước khi trời tối.",
			"Năm ấy lũ lớn, nhiều gia đình phải dời đi xa.",
		];
		const text = sentences
			.map((_, i) => [...sentences.slice(i), ...sentences.slice(0, i)].join(" "))
			.join("\n\n");
		const v1 = words(text, 1);
		const v2 = words(text, 2);
		expect(v1).toContain("Vit");
		const result = alignTexts({ text, tokenizerVersion: 1 }, { text, tokenizerVersion: 2 });
		if (!result.ok) throw new Error(result.message);
		expect(result.stats.sharedFraction).toBeGreaterThan(0.95);
		expect(mapped(result.runs, v1.indexOf("Vit"))).toBe(v2.indexOf("Việt"));
	});

	it("refuses a different text", () => {
		const other = Array.from({ length: 40 }, (_, k) =>
			k % 3 === 0 ? "The ship left the harbour at dawn." : "Gulls followed it out of the bay.",
		).join(" ");
		const book = Array.from({ length: 20 }, () => PROSE).join(" ");
		const result = alignTexts({ text: book }, { text: other });
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toBe("too-different");
		expect(result.stats.sharedFraction).toBeLessThan(0.5);
	});

	it("shifts past a heading put in front of a non-Latin text", () => {
		const russian =
			"Он долго смотрел в окно и молчал. Потом встал, взял шапку и вышел на улицу, где шёл снег.";
		const revised = `Глава первая\n\n${russian}`;
		const result = alignTexts(
			{ text: russian, tokenizerVersion: 2 },
			{ text: revised, tokenizerVersion: 2 },
		);
		if (!result.ok) throw new Error(result.message);
		const length = words(russian, 2).length;
		expect(result.runs).toEqual([{ from: 0, to: 2, length }]);
	});

	it("refuses a revision that keeps only a fragment of the book", () => {
		const book = Array.from({ length: 30 }, (_, k) => `${PROSE} Part ${k}.`).join("\n\n");
		const fragment = PROSE;
		const result = alignTexts({ text: book }, { text: fragment });
		expect(result).toMatchObject({ ok: false, reason: "too-different" });
		expect(result.stats.sharedFraction).toBeGreaterThan(0.9);
		expect(result.stats.longerFraction).toBeLessThan(0.25);
	});

	it("refuses a map with more runs than a stored map may hold", () => {
		const a: string[] = [];
		const b: string[] = [];
		for (let k = 0; k < 100_001; k++) {
			const group = [`a${k}`, `b${k}`, `c${k}`, `d${k}`];
			a.push(...group, "|");
			b.push(...group);
		}
		const result = alignWordLists(a, b);
		expect(result).toMatchObject({ ok: false, reason: "too-fragmented" });
	});

	it("refuses an empty side but maps two empty texts", () => {
		expect(alignTexts({ text: PROSE }, { text: "" })).toMatchObject({ ok: false, reason: "empty" });
		expect(alignTexts({ text: "" }, { text: "" })).toMatchObject({ ok: true, runs: [] });
	});
});

function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const VOCAB = Array.from({ length: 400 }, (_, k) => `w${k.toString(36)}`);

function edit(source: string[], random: () => number): string[] {
	const out: string[] = [];
	for (const word of source) {
		const roll = random();
		if (roll < 0.03) continue;
		if (roll < 0.06) out.push(VOCAB[Math.floor(random() * VOCAB.length)]);
		out.push(roll < 0.08 ? `${word}x` : word);
	}
	return out;
}

describe("alignWordLists properties", () => {
	it("returns a valid monotone map whose pairs are equal words, for random edits", () => {
		for (let seed = 1; seed <= 40; seed++) {
			const random = rng(seed);
			const length = 50 + Math.floor(random() * 3000);
			const a = Array.from({ length }, () => VOCAB[Math.floor(random() * VOCAB.length)]);
			const b = edit(a, random);
			const result = alignWordLists(a, b);
			expectValidMap(result.ok ? result.runs : [], a.length, b.length);
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			// Character refinement may pair a replaced word with a lookalike; equal pairs must dominate.
			const all = pairs(a, b, result.runs);
			const unequal = all.filter((pair) => {
				const [left, right] = pair.split(">");
				return right !== left && right !== `${left}x`;
			});
			expect(unequal.length).toBeLessThan(all.length * 0.05);
			expect(result.stats.matched).toBeGreaterThan(a.length * 0.8);
		}
	});

	it("gives the same answer every time", () => {
		const random = rng(7);
		const a = Array.from({ length: 5000 }, () => VOCAB[Math.floor(random() * VOCAB.length)]);
		const b = edit(a, random);
		expect(alignWordLists(a, b)).toEqual(alignWordLists(a, b));
	});
});

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
const stderr = (globalThis as { process?: { stderr: { write(text: string): void } } }).process
	?.stderr;

/** Run with ALIGNER_PERF=1; the number goes to stderr, the budget is generous so a slow machine does not flake. */
describe.runIf(env?.ALIGNER_PERF === "1")("aligner perf", () => {
	it("aligns a 1.2M-word book against a lightly edited revision", () => {
		const random = rng(42);
		const vocab = Array.from({ length: 30_000 }, (_, k) => `${k.toString(36)}a`);
		const zipf = () => vocab[Math.floor(vocab.length * random() ** 3)];
		const paragraphs: string[] = [];
		let count = 0;
		while (count < 1_200_000) {
			const n = 40 + Math.floor(random() * 120);
			paragraphs.push(Array.from({ length: n }, zipf).join(" "));
			count += n;
		}
		const original = paragraphs.join("\n\n");
		const revised = paragraphs
			.map((p, k) => {
				if (k % 50 === 0) return `# Chapter ${k / 50}\n\n${p}`;
				if (k % 7 === 0) return p.replace(" ", ",").replace(/ \S+ /, " inserted words here ");
				return p;
			})
			.join("\n\n");

		const t0 = performance.now();
		const result = alignTexts({ text: original }, { text: revised });
		const ms = performance.now() - t0;
		stderr?.write(
			`aligner: ${count} words in ${Math.round(ms)} ms ${JSON.stringify(result.stats)}\n`,
		);
		expect(result.ok).toBe(true);
		expect(ms).toBeLessThan(15_000);
	}, 60_000);
});
