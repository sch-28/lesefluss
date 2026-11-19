// E1 fidelity spike driver (LESE-80.2): converts each book with the prototype
// importer and today's importer on the dev page at /spikes/e1/fidelity/, and
// takes randomized original/prototype screenshot pairs for the blind A/B.
// Usage: node run-fidelity.mjs <base url> <out dir> <book file>...
// Book files stay outside the repo; the A/B key goes to <out dir>/ab-key.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium } from "@playwright/test";

const [base, outDir, ...books] = process.argv.slice(2);
if (!books.length) throw new Error("usage: run-fidelity.mjs <base> <outDir> <book>...");
const abDir = join(outDir, "ab");
mkdirSync(abDir, { recursive: true });

let seed = 80_2;
const random = () => {
	seed = (seed * 1103515245 + 12345) % 2 ** 31;
	return seed / 2 ** 31;
};

let browser = await chromium.launch();
const results = {};
const key = [];
let pair = 0;
for (const book of books) {
	const name = basename(join(book, ".."));
	if (!browser.isConnected()) browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 460, height: 800 } });
	const t0 = Date.now();
	try {
		await page.goto(`${base}/spikes/e1/fidelity/`);
		await page.setInputFiles("#file", book);
		await page.waitForFunction(() => document.title === "done", null, {
			timeout: 300_000,
			polling: 1000,
		});
		const result = await page.evaluate(() => window.__result);
		result.wallMs = Date.now() - t0;
		results[name] = result;
		console.log(name, JSON.stringify(summary(result)));
		const docs = await page.evaluate(() => window.__fidelity.docCount());
		if (docs > 0) {
			for (const [at, fraction] of [
				[0.35, 0],
				[0.65, 0.5],
			]) {
				const docIndex = Math.min(docs - 1, Math.floor(docs * at));
				pair++;
				const originalFirst = random() < 0.5;
				const id = String(pair).padStart(2, "0");
				for (const [slot, which] of originalFirst
					? [
							["A", "original"],
							["B", "prototype"],
						]
					: [
							["A", "prototype"],
							["B", "original"],
						]) {
					await page.evaluate(
						([w, d, f]) => window.__fidelity.view(w, d, f),
						[which, docIndex, fraction],
					);
					await page.waitForTimeout(300);
					await page.locator("#view").screenshot({ path: join(abDir, `pair-${id}-${slot}.png`) });
				}
				key.push({
					pair: id,
					book: name,
					docIndex,
					fraction,
					A: originalFirst ? "original" : "prototype",
				});
			}
		}
	} catch (e) {
		results[name] = { error: String(e), wallMs: Date.now() - t0 };
		console.log(name, "ERROR", String(e).slice(0, 200));
	} finally {
		await page.close().catch(() => {});
	}
	writeFileSync(join(outDir, "fidelity.json"), JSON.stringify(results, null, 2));
	writeFileSync(join(outDir, "ab-key.json"), JSON.stringify(key, null, 2));
}
await browser.close().catch(() => {});

function summary(r) {
	if (r.error) return { error: r.error };
	if (r.kind === "pdf") return { pdf: r.today.ok ? r.today.chars : r.today.error };
	if (r.refused) return { refused: r.refused, today: r.today.ok ? r.today.chars : r.today.error };
	const s = r.prototype.styles.total;
	return {
		ref: r.refChars,
		loss: r.prototype.extractionLoss,
		skipped: r.skippedSpine?.length ?? 0,
		renderLoss: r.prototype.renderLoss,
		styled: s.ref ? `${s.kept}/${s.ref}` : "0/0",
		dropped: Object.keys(r.prototype.coverage.dropped).length,
		todayLoss: r.today.contentLoss,
	};
}
