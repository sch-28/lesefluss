import type { StyleOf } from "./convert";
import { createDeclaredStyleOf } from "./declared-style";
import { type ParsedSection, SECTION_CSP, sectionBody } from "./sanitize";

export interface LoadedSection {
	body: Element;
	styleOf: StyleOf;
	dispose(): void;
}

/** Where a sanitized section is styled: a real layout engine, or the declared cascade. */
export interface SectionHost {
	load(section: ParsedSection): Promise<LoadedSection>;
}

/** The cascade from tags and declared CSS, read straight off the parsed document. Runs anywhere a DOM does. */
export const declaredSectionHost: SectionHost = {
	async load({ doc }) {
		const body = sectionBody(doc);
		if (!body) throw new Error("section has no body");
		return { body, styleOf: createDeclaredStyleOf(doc), dispose() {} };
	},
};

const FRAME_LOAD_TIMEOUT_MS = 20_000;

/**
 * Styles each section in a hidden frame of `host` and reads `getComputedStyle`
 * per element, so class-based italics, small caps and indents come from the
 * book's own CSS as a browser resolves it. The frame is sandboxed with
 * `allow-same-origin` only: the importer can read its document, and no script
 * in it runs. Browser only.
 */
export function createFrameSectionHost(host: Document): SectionHost {
	return {
		async load({ doc, mime }) {
			// Serialized HTML parses differently than the tree it came from (mXSS), so an HTML
			// section is copied into the frame as nodes, never re-parsed.
			const source =
				mime === "application/xhtml+xml"
					? new XMLSerializer().serializeToString(doc)
					: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${SECTION_CSP}"></head><body></body></html>`;
			const url = URL.createObjectURL(new Blob([source], { type: mime }));
			const frame = host.createElement("iframe");
			frame.setAttribute("sandbox", "allow-same-origin");
			frame.setAttribute("aria-hidden", "true");
			frame.tabIndex = -1;
			frame.style.cssText =
				"position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none";
			const dispose = () => {
				frame.remove();
				URL.revokeObjectURL(url);
			};
			try {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(
						() => reject(new Error("section frame timed out")),
						FRAME_LOAD_TIMEOUT_MS,
					);
					frame.onload = () => {
						clearTimeout(timer);
						resolve();
					};
					frame.onerror = () => {
						clearTimeout(timer);
						reject(new Error("section frame failed"));
					};
					frame.src = url;
					host.body.append(frame);
				});
				const win = frame.contentWindow;
				const loaded = frame.contentDocument;
				if (loaded && mime === "text/html") copyTree(doc, loaded);
				const body = loaded ? sectionBody(loaded) : null;
				if (!win || !body) throw new Error("section frame has no body");
				return { body, styleOf: (el) => win.getComputedStyle(el), dispose };
			} catch (err) {
				dispose();
				throw err;
			}
		},
	};
}

function copyTree(from: Document, to: Document): void {
	const copyAttributes = (source: Element | null, target: Element | null) => {
		for (const attr of Array.from(source?.attributes ?? []))
			target?.setAttribute(attr.name, attr.value);
	};
	const copyChildren = (source: Element | null, target: Element | null) => {
		for (const child of Array.from(source?.childNodes ?? []))
			target?.append(to.importNode(child, true));
	};
	copyAttributes(from.documentElement, to.documentElement);
	copyAttributes(from.body, to.body);
	copyChildren(from.head, to.head);
	copyChildren(from.body, to.body);
}
