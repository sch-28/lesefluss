import { blobToRawInput, runImportPipeline } from "@lesefluss/book-import";
import { type Canonical, extractCanonical } from "./canonical";
import { FixedLayoutError, openEpub, type SpineDoc } from "./epub-source";
import { align, comparable, stylePreservation, symbolCoverage } from "./metrics";
import { renderCanonical } from "./render";

const READER_CSS = `
html { background: #fdfcfb; color: #1a1a1a; }
body { margin: 16px; font: 18px/1.5 Georgia, serif; }
p { margin: 0 0 0.8em; }
img { max-width: 100%; display: block; margin: 0.8em auto; }
`;
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/;

async function loadPdfjs() {
	const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { default: Worker } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker");
	mod.GlobalWorkerOptions.workerPort = new Worker();
	return mod;
}

const frame = document.getElementById("view") as HTMLIFrameElement;

function show(html: string, mime: string): Promise<Document> {
	return new Promise((resolve, reject) => {
		const old = frame.src;
		const url = URL.createObjectURL(new Blob([html], { type: mime }));
		const timer = setTimeout(() => reject(new Error("load timeout")), 20000);
		frame.onload = () => {
			clearTimeout(timer);
			const doc = frame.contentDocument;
			if (doc) resolve(doc);
			else reject(new Error("no document"));
		};
		frame.src = url;
		if (old.startsWith("blob:")) URL.revokeObjectURL(old);
	});
}

function readerPage(c: Canonical): string {
	const doc = document.implementation.createHTMLDocument("prototype");
	const style = doc.createElement("style");
	style.textContent = READER_CSS;
	doc.head.append(style);
	doc.body.append(renderCanonical(doc, c));
	return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

function concat(parts: Canonical[]): Canonical {
	const out: Canonical = {
		text: "",
		headings: [],
		runs: [],
		images: [],
		ref: { chars: "", flags: new Uint8Array() },
	};
	const flags: number[] = [];
	for (const p of parts) {
		if (!p.text && !p.images.length && !p.ref.chars) continue;
		const offset = out.text && p.text ? out.text.length + 2 : out.text.length;
		if (out.text && p.text) out.text += "\n\n";
		out.text += p.text;
		for (const r of p.runs)
			out.runs.push({ start: r.start + offset, end: r.end + offset, flags: r.flags });
		for (const i of p.images) out.images.push({ ...i, char: i.char + offset });
		for (const h of p.headings) out.headings.push({ ...h, char: h.char + offset });
		out.ref.chars += p.ref.chars;
		for (const f of p.ref.flags) flags.push(f);
	}
	out.ref.flags = Uint8Array.from(flags);
	return out;
}

/** Drops invisible characters from a reference, keeping chars and flags parallel. */
function visibleOnly(ref: Canonical["ref"]): Canonical["ref"] {
	let chars = "";
	const flags: number[] = [];
	let i = 0;
	for (const ch of ref.chars) {
		if (!INVISIBLE.test(ch)) {
			chars += ch;
			for (let k = 0; k < ch.length; k++) flags.push(ref.flags[i]);
		}
		i++;
	}
	return { chars, flags: Uint8Array.from(flags) };
}

const countBy = (doc: Document, sel: string) => doc.querySelectorAll(sel).length;

let lastDocs: { doc: SpineDoc; canonical: Canonical }[] = [];

async function today(file: File) {
	const t0 = performance.now();
	try {
		const payload = await runImportPipeline(await blobToRawInput(file, file.name), { loadPdfjs });
		return {
			ok: true as const,
			ms: Math.round(performance.now() - t0),
			content: payload.content,
			chapters: payload.chapters?.length ?? 0,
			images: payload.images?.length ?? 0,
		};
	} catch (e) {
		return { ok: false as const, error: String(e instanceof Error ? e.message : e) };
	}
}

async function run(file: File) {
	const baseline = await today(file);
	const baselineReport = baseline.ok
		? {
				ok: true,
				ms: baseline.ms,
				chars: baseline.content.length,
				chapters: baseline.chapters,
				images: baseline.images,
				coverage: symbolCoverage(baseline.content),
			}
		: baseline;
	if (/\.pdf$/i.test(file.name)) return { kind: "pdf", today: baselineReport };

	let source: Awaited<ReturnType<typeof openEpub>>;
	try {
		source = await openEpub(await file.arrayBuffer());
	} catch (e) {
		if (e instanceof FixedLayoutError)
			return { kind: "epub", refused: e.message, today: baselineReport };
		throw e;
	}
	const parts: Canonical[] = [];
	let extractionLoss = 0;
	const extractionSamples: string[] = [];
	const features = { math: 0, table: 0, img: 0, sup: 0, aside: 0, noteref: 0, firstLetter: 0 };
	lastDocs = [];
	for (const doc of source.docs) {
		const d = await show(doc.html, doc.mime);
		const win = d.defaultView;
		if (!win || !d.body) {
			source.skipped.push(doc.href);
			extractionLoss += comparable(doc.sourceText).length;
			continue;
		}
		const c = extractCanonical(d.body, (el) => win.getComputedStyle(el));
		parts.push(c);
		lastDocs.push({ doc, canonical: c });
		const direct = align(comparable(doc.sourceText), comparable(c.text));
		extractionLoss += direct.lost;
		extractionSamples.push(...direct.samples.slice(0, 20 - extractionSamples.length));
		features.math += countBy(d, "math");
		features.table += countBy(d, "table");
		features.img += countBy(d, "img, image");
		features.sup += countBy(d, "sup");
		features.aside += countBy(d, "aside");
		features.noteref += d.querySelectorAll('[*|type~="noteref"], [epub\\:type~="noteref"]').length;
		features.firstLetter += Array.from(d.styleSheets).reduce((n, s) => {
			try {
				return (
					n +
					Array.from(s.cssRules).filter((r) => /::?first-letter|small-caps/.test(r.cssText)).length
				);
			} catch {
				return n;
			}
		}, 0);
	}
	const book = concat(parts);
	const rendered = await show(readerPage(book), "text/html");
	const rwin = rendered.defaultView;
	const article = rendered.querySelector("article");
	if (!rwin || !article) throw new Error("render failed");
	const back = extractCanonical(article, (el) => rwin.getComputedStyle(el));

	const ref = visibleOnly(book.ref);
	const out = visibleOnly(back.ref);
	const roundTrip = align(ref.chars, out.chars);
	const todayAlign = baseline.ok ? align(ref.chars, comparable(baseline.content)) : null;
	return {
		kind: "epub",
		docs: source.docs.length,
		skippedSpine: source.skipped,
		features,
		refChars: ref.chars.length,
		prototype: {
			/** Unsanitized body text of every spine doc vs the canonical text: the hard-gate number. */
			extractionLoss,
			extractionSamples,
			chars: book.text.length,
			runs: book.runs.length,
			images: book.images.length,
			/** Canonical walk's reference vs the rendered prototype: the render path only. */
			renderLoss: roundTrip.lost,
			renderLossSamples: roundTrip.samples,
			styles: stylePreservation(ref.flags, out.flags, roundTrip.map),
			coverage: symbolCoverage(book.text),
		},
		today: {
			...baselineReport,
			contentLoss: todayAlign?.lost ?? null,
			lossSamples: todayAlign?.samples ?? [],
			styledRefChars: stylePreservation(
				ref.flags,
				new Uint8Array(1),
				new Int32Array(ref.flags.length).fill(-1),
			).total.ref,
		},
	};
}

/**
 * Shows one spot of a spine document for the blind A/B: the original with its
 * publisher CSS, or the prototype's rendering scrolled to the same block.
 */
async function view(which: "original" | "prototype", docIndex: number, fraction: number) {
	const entry = lastDocs[docIndex];
	if (!entry) return null;
	const original = await show(entry.doc.html, entry.doc.mime);
	const scroller = original.scrollingElement ?? original.documentElement;
	scroller.scrollTop = Math.max(0, (scroller.scrollHeight - frame.clientHeight) * fraction);
	const top = original.elementFromPoint(40, 8);
	const key = (
		top?.closest("p, div, li, h1, h2, h3, h4, h5, h6, td, blockquote") ?? top
	)?.textContent
		?.replace(/\s+/g, " ")
		.trim()
		.slice(0, 40);
	if (which === "original") return key ?? "";
	const rendered = await show(readerPage(entry.canonical), "text/html");
	const blocks = Array.from(rendered.querySelectorAll("article > *"));
	const target = key
		? blocks.find((b) => (b.textContent ?? "").replace(/\s+/g, " ").includes(key))
		: null;
	if (target) target.scrollIntoView({ block: "start" });
	else {
		const s = rendered.scrollingElement ?? rendered.documentElement;
		s.scrollTop = (s.scrollHeight - frame.clientHeight) * fraction;
	}
	return key ?? "";
}

declare global {
	interface Window {
		__fidelity: { run: typeof run; view: typeof view; docCount: () => number };
	}
}
window.__fidelity = { run, view, docCount: () => lastDocs.length };

const input = document.getElementById("file") as HTMLInputElement;
input.addEventListener("change", () => {
	const file = input.files?.[0];
	if (!file) return;
	document.title = "running";
	run(file).then(
		(r) => {
			(window as unknown as { __result: unknown }).__result = r;
			document.title = "done";
		},
		(e) => {
			(window as unknown as { __result: unknown }).__result = { error: String(e) };
			document.title = "done";
		},
	);
});
