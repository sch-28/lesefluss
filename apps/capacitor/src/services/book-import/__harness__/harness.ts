import { createFrameSectionHost, runImportPipeline } from "@lesefluss/book-import";
import {
	parseSection,
	SECTION_CSP,
	sanitizeSection,
} from "@lesefluss/book-import/convert/sanitize";
import { buildEpub, type EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";

/**
 * Dev-only page for the import spec: builds a synthetic EPUB in the page and
 * runs it through the book-format importer with the real sandboxed-frame
 * cascade, so the spec sees what a browser does, not happy-dom.
 */
export type HarnessResult =
	| { ok: true; content: string; markup: unknown; ms: number; sections: number }
	| { ok: false; error: string; ms: number };

async function importFixture(fixture: EpubFixture): Promise<HarnessResult> {
	const bytes = await buildEpub(fixture);
	const started = performance.now();
	try {
		const payload = await runImportPipeline(
			{ kind: "bytes", bytes, fileName: "book.epub" },
			{ epubFormat: { createSectionHost: () => createFrameSectionHost(document) } },
		);
		return {
			ok: true,
			content: payload.content,
			markup: payload.markup ?? null,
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

declare global {
	interface Window {
		importFixture: typeof importFixture;
		loadRawSection: typeof loadRawSection;
		loadSanitizedWithLeak: typeof loadSanitizedWithLeak;
	}
}

window.importFixture = importFixture;
window.loadRawSection = loadRawSection;
window.loadSanitizedWithLeak = loadSanitizedWithLeak;
document.body.dataset.ready = "1";
