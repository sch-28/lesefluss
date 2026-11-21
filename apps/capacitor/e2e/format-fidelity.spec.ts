import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * The format fidelity suite in real Chromium (LESE-85.13): the computed-style
 * expectations happy-dom cannot meet, glyph coverage of every reader font, and
 * the opt-in private-book gate.
 */
const HARNESS = "/services/book-import/__harness__/index.html";

type FidelityResult = {
	name: string;
	failures: string[];
	chars: number;
	charsLost: number;
	marks: Record<string, number>;
	ms: number;
	longestTaskMs: number;
};
type HarnessWindow = Window & {
	fidelityFixtureNames(): string[];
	checkFidelityFixture(name: string): Promise<FidelityResult>;
	checkEpubBase64(name: string, base64: string): Promise<FidelityResult>;
	readerFontStacks(): { label: string; stack: string; face: string | null }[];
	missingGlyphs(stack: string, face: string | null, text: string): Promise<string[]>;
};

async function openHarness(page: Page) {
	await page.goto(HARNESS);
	await page.waitForSelector("body[data-ready='1']", { state: "attached" });
}

/** The scripts-and-symbols fixture's samples a reader font must show, itself or by fallback. */
const GLYPH_SAMPLES = {
	Cyrillic: "Война и мир",
	Greek: "Ἐν ἀρχῇ ἦν ὁ λόγος",
	CJK: "吾輩は猫である。",
	symbols: "∑∫√∞≠≤→⇒½№℃€¥©®",
};

/** Over this, the convert should move to a worker or yield between chunks. */
const MAIN_THREAD_BUDGET_MS = 200;

test.describe("format fidelity in Chromium", () => {
	test("every fixture keeps its text and styled runs, the computed-style ones included", async ({
		page,
	}) => {
		await openHarness(page);
		const results = await page.evaluate(async () => {
			const w = window as unknown as HarnessWindow;
			const out: FidelityResult[] = [];
			for (const name of w.fidelityFixtureNames()) out.push(await w.checkFidelityFixture(name));
			return out;
		});
		expect(results.length).toBeGreaterThan(10);
		const largest = results.reduce((a, b) => (b.chars > a.chars ? b : a));
		console.log(
			`largest fixture ${largest.name}: ${largest.chars} chars in ${Math.round(largest.ms)} ms, longest main-thread task ${Math.round(largest.longestTaskMs)} ms`,
		);
		expect(results.flatMap((r) => r.failures)).toEqual([]);
		expect(largest.longestTaskMs).toBeLessThan(MAIN_THREAD_BUDGET_MS);
	});

	test("every reader font shows the symbol, Cyrillic, Greek and CJK samples", async ({ page }) => {
		await openHarness(page);
		const missing = await page.evaluate(async (samples) => {
			const w = window as unknown as HarnessWindow;
			const lines: string[] = [];
			for (const font of w.readerFontStacks())
				for (const [script, text] of Object.entries(samples))
					for (const char of await w.missingGlyphs(font.stack, font.face, text))
						lines.push(
							`${font.label} (${font.stack}): no glyph for ${script} "${char}" U+${char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}`,
						);
			return lines;
		}, GLYPH_SAMPLES);
		expect(missing).toEqual([]);
	});

	test("names a character no font can show", async ({ page }) => {
		await openHarness(page);
		const missing = await page.evaluate(() =>
			(window as unknown as HarnessWindow).missingGlyphs("Literata, serif", "Literata", "a͹"),
		);
		expect(missing).toEqual(["͹"]);
	});

	/**
	 * The pre-release gate over books that cannot be redistributed (LESE-134.2):
	 * `FIDELITY_EPUB_DIR=<folder> pnpm fidelity:private`. Reports each book's text loss
	 * and styled runs and fails on any loss.
	 */
	test("@fidelity-private every private book keeps its text", async ({ page }) => {
		const dir = process.env.FIDELITY_EPUB_DIR;
		test.skip(!dir, "FIDELITY_EPUB_DIR names no folder");
		if (!dir) return;
		const files = readdirSync(dir)
			.filter((f) => f.toLowerCase().endsWith(".epub"))
			.sort();
		expect(files.length, `no .epub in ${dir}`).toBeGreaterThan(0);
		test.setTimeout(files.length * 120_000);
		await openHarness(page);
		const failures: string[] = [];
		for (const file of files) {
			const base64 = readFileSync(join(dir, file)).toString("base64");
			const result = await page.evaluate(
				([name, bytes]) => (window as unknown as HarnessWindow).checkEpubBase64(name, bytes),
				[basename(file, ".epub"), base64] as const,
			);
			const runs = Object.entries(result.marks)
				.map(([type, n]) => `${type} ${n}`)
				.join(", ");
			console.log(
				`${file}: ${result.charsLost}/${result.chars} chars lost, ${result.failures.length} problems, styled runs: ${runs || "none"}, ${Math.round(result.ms)} ms, longest main-thread task ${Math.round(result.longestTaskMs)} ms`,
			);
			for (const line of result.failures) console.log(`  ${line}`);
			failures.push(...result.failures);
		}
		expect(failures).toEqual([]);
	});
});
