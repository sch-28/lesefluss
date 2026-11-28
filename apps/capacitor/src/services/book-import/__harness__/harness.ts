import { createFrameSectionHost, runImportPipeline } from "@lesefluss/book-import";
import {
	parseSection,
	SECTION_CSP,
	sanitizeSection,
} from "@lesefluss/book-import/convert/sanitize";
import { checkFidelity, fidelityFailures } from "@lesefluss/book-import/fidelity/check";
import {
	type FidelityFixture,
	SYNTHETIC_FIXTURES,
	standardEbooksFixtures,
} from "@lesefluss/book-import/fidelity/fixtures";
import { buildEpub, type EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { FONT_FAMILIES, registerReaderFonts } from "../../../theme/reader-fonts";

/**
 * Dev-only page for the import spec: builds a synthetic EPUB in the page and
 * runs it through the book-format importer with the real sandboxed-frame
 * cascade, so the spec sees what a browser does, not happy-dom.
 */
export type HarnessResult =
	| {
			ok: true;
			content: string;
			markup: unknown;
			pageCount: number | null;
			ms: number;
			sections: number;
	  }
	| { ok: false; error: string; ms: number };

async function importFixture(fixture: EpubFixture): Promise<HarnessResult> {
	const bytes = await buildEpub(fixture);
	const started = performance.now();
	try {
		const payload = await runImportPipeline(
			{ kind: "bytes", bytes, fileName: "book.epub" },
			{ bookFormat: { createSectionHost: () => createFrameSectionHost(document) } },
		);
		return {
			ok: true,
			content: payload.content,
			markup: payload.markup ?? null,
			pageCount: payload.pageCount ?? null,
			ms: performance.now() - started,
			sections: fixture.chapters.length,
		};
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
			ms: performance.now() - started,
		};
	}
}

/**
 * Loads one section into the frame host as given, with no sanitizing, so a
 * spec can pin the frame's own sandbox and the CSP apart from the scrub.
 */
async function loadRawSection(source: string, withCsp: boolean): Promise<string> {
	const section = parseSection(source, new DOMParser());
	const head = section.doc.getElementsByTagName("head")[0];
	if (withCsp && head) {
		const meta = section.doc.createElementNS("http://www.w3.org/1999/xhtml", "meta");
		meta.setAttribute("http-equiv", "Content-Security-Policy");
		meta.setAttribute("content", SECTION_CSP);
		head.insertBefore(meta, head.firstChild);
	}
	const loaded = await createFrameSectionHost(document).load(section);
	// Give a script or an image in the frame time to act before the frame goes.
	await new Promise((resolve) => setTimeout(resolve, 300));
	const text = loaded.body.textContent ?? "";
	loaded.dispose();
	return text;
}

/**
 * Sanitizes a section, then plants a remote image the scrub would have removed
 * and loads it, so a spec can see whether the CSP the sanitizer placed applies.
 */
async function loadSanitizedWithLeak(source: string, leakUrl: string): Promise<string> {
	const section = parseSection(source, new DOMParser());
	await sanitizeSection(section, "/c.xhtml", async () => null);
	const body = Array.from(section.doc.documentElement.children).find(
		(el) => el.localName === "body",
	);
	const img = section.doc.createElementNS("http://www.w3.org/1999/xhtml", "img");
	img.setAttribute("src", leakUrl);
	body?.appendChild(img);
	const loaded = await createFrameSectionHost(document).load(section);
	await new Promise((resolve) => setTimeout(resolve, 300));
	const text = loaded.body.textContent ?? "";
	loaded.dispose();
	return text;
}

const FIXTURE_FILES = import.meta.glob<string>(
	"../../../../../../packages/book-import/fixtures/standard-ebooks/**/*.{xhtml,css}",
	{ query: "?raw", import: "default", eager: true },
);
const readFixtureFile = (path: string) => {
	const text = FIXTURE_FILES[`../../../../../../packages/book-import/fixtures/${path}`];
	if (text === undefined) throw new Error(`no fixture file ${path}`);
	return text;
};
const FIDELITY_FIXTURES: FidelityFixture[] = [
	...SYNTHETIC_FIXTURES,
	...standardEbooksFixtures(readFixtureFile),
];

export type FidelityResult = {
	name: string;
	failures: string[];
	chars: number;
	charsLost: number;
	marks: Record<string, number>;
	ms: number;
	/** The longest main-thread task while the book converted. */
	longestTaskMs: number;
};

/** Imports EPUB bytes as the app does and holds the result against the book's own files. */
async function checkEpub(
	name: string,
	bytes: ArrayBuffer,
	expectations: FidelityFixture["expect"] = [],
): Promise<FidelityResult> {
	let longestTaskMs = 0;
	const observer = new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) longestTaskMs = Math.max(longestTaskMs, entry.duration);
	});
	observer.observe({ type: "longtask" });
	const started = performance.now();
	try {
		const payload = await runImportPipeline(
			{ kind: "bytes", bytes: bytes.slice(0), fileName: `${name}.epub` },
			{ bookFormat: { createSectionHost: () => createFrameSectionHost(document) } },
		);
		const ms = performance.now() - started;
		// Long tasks are reported after they end; let the last one land.
		await new Promise((resolve) => setTimeout(resolve, 50));
		const report = await checkFidelity(name, bytes, payload, expectations);
		return {
			name,
			failures: fidelityFailures(report),
			chars: report.chars.total,
			charsLost: report.chars.lost,
			marks: report.marks,
			ms,
			longestTaskMs,
		};
	} finally {
		observer.disconnect();
	}
}

const fidelityFixtureNames = () => FIDELITY_FIXTURES.map((f) => f.name);

/** One fidelity fixture with every expectation, the computed-style ones included. */
async function checkFidelityFixture(name: string): Promise<FidelityResult> {
	const fixture = FIDELITY_FIXTURES.find((f) => f.name === name);
	if (!fixture) throw new Error(`no fidelity fixture ${name}`);
	return checkEpub(name, await buildEpub(fixture.epub), fixture.expect);
}

/** A private book from the spec, as base64 so it crosses `page.evaluate`. */
async function checkEpubBase64(name: string, base64: string): Promise<FidelityResult> {
	const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
	return checkEpub(name, bytes.buffer);
}

/** The reader's font choices with the stack each lays text out in. */
function readerFontStacks(): { label: string; stack: string; face: string | null }[] {
	return FONT_FAMILIES.map((f) => ({
		label: f.label,
		stack: f.stack ?? "system-ui, sans-serif",
		face: f.face ?? null,
	}));
}

// Unassigned, so no font has it: whatever it draws is the missing-glyph box.
const NO_GLYPH = "\u0378";

/**
 * The characters of `text` that draw as the missing-glyph box in `stack`,
 * with every fallback the stack and the system give it.
 */
async function missingGlyphs(stack: string, face: string | null, text: string): Promise<string[]> {
	if (face) await document.fonts.load(`32px "${face}"`, text);
	await document.fonts.ready;
	const canvas = document.createElement("canvas");
	canvas.width = 64;
	canvas.height = 64;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) throw new Error("no 2d canvas");
	ctx.font = `32px ${stack}`;
	ctx.textBaseline = "middle";
	const draw = (char: string) => {
		ctx.clearRect(0, 0, 64, 64);
		ctx.fillText(char, 8, 32);
		return `${ctx.measureText(char).width}:${ctx.getImageData(0, 0, 64, 64).data.join(",")}`;
	};
	const box = draw(NO_GLYPH);
	const chars = [...new Set(Array.from(text).filter((c) => !/[\p{Z}\p{Cc}\p{Cf}\p{M}]/u.test(c)))];
	return chars.filter((c) => draw(c) === box);
}

declare global {
	interface Window {
		importFixture: typeof importFixture;
		loadRawSection: typeof loadRawSection;
		loadSanitizedWithLeak: typeof loadSanitizedWithLeak;
		fidelityFixtureNames: typeof fidelityFixtureNames;
		checkFidelityFixture: typeof checkFidelityFixture;
		checkEpubBase64: typeof checkEpubBase64;
		readerFontStacks: typeof readerFontStacks;
		missingGlyphs: typeof missingGlyphs;
	}
}

window.importFixture = importFixture;
window.loadRawSection = loadRawSection;
window.loadSanitizedWithLeak = loadSanitizedWithLeak;
window.fidelityFixtureNames = fidelityFixtureNames;
window.checkFidelityFixture = checkFidelityFixture;
window.checkEpubBase64 = checkEpubBase64;
window.readerFontStacks = readerFontStacks;
window.missingGlyphs = missingGlyphs;
registerReaderFonts();
document.body.dataset.ready = "1";
