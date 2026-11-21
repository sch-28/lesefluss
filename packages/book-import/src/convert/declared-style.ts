import type { StyleOf, StyleView } from "./convert";
import { elementsOf } from "./sanitize";

/**
 * A `StyleOf` from tags, presentational attributes, inline `style` and the
 * section's `<style>` rules, without layout. It uses only DOM core calls
 * (`getAttribute`, `matches`, `parentElement`, `textContent`), so it runs in
 * a browser, in happy-dom and under linkedom on the server. Selectors the DOM
 * implementation cannot match (namespaced `epub|type`, pseudo-elements) are
 * left out, and `@media`/`@supports` blocks are skipped.
 */
export function createDeclaredStyleOf(doc: Document): StyleOf {
	const sheet = buildSheet(doc);
	const cache = new WeakMap<Element, StyleView>();
	const styleOf = (el: Element): StyleView => {
		const cached = cache.get(el);
		if (cached) return cached;
		const parent = el.parentElement;
		const view = resolve(el, parent ? styleOf(parent) : ROOT, sheet);
		cache.set(el, view);
		return view;
	};
	return styleOf;
}

type Prop = keyof StyleView;

const ROOT: StyleView = {
	display: "block",
	whiteSpace: "normal",
	fontStyle: "normal",
	fontWeight: "400",
	fontVariantCaps: "normal",
	fontVariant: "normal",
	verticalAlign: "baseline",
	fontFamily: "serif",
	textAlign: "start",
	marginLeft: "0px",
	paddingLeft: "0px",
	textIndent: "0px",
	fontSize: "16px",
	direction: "ltr",
	writingMode: "horizontal-tb",
	textDecorationLine: "none",
	textCombineUpright: "none",
};

const INHERITED = new Set<Prop>([
	"whiteSpace",
	"fontStyle",
	"fontWeight",
	"fontVariantCaps",
	"fontVariant",
	"fontFamily",
	"textAlign",
	"textIndent",
	"fontSize",
	"direction",
	"writingMode",
	"textCombineUpright",
]);

const BLOCK_TAGS = [
	"address",
	"article",
	"aside",
	"blockquote",
	"body",
	"center",
	"dd",
	"details",
	"dialog",
	"div",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"hr",
	"html",
	"legend",
	"listing",
	"main",
	"menu",
	"nav",
	"ol",
	"p",
	"pre",
	"search",
	"section",
	"summary",
	"ul",
	"xmp",
];

const UA: Record<string, Partial<StyleView>> = {
	li: { display: "list-item" },
	table: { display: "table" },
	caption: { display: "table-caption", textAlign: "center" },
	thead: { display: "table-header-group" },
	tbody: { display: "table-row-group" },
	tfoot: { display: "table-footer-group" },
	tr: { display: "table-row" },
	td: { display: "table-cell" },
	th: { display: "table-cell", fontWeight: "700", textAlign: "center" },
	head: { display: "none" },
	script: { display: "none" },
	style: { display: "none" },
	template: { display: "none" },
	title: { display: "none" },
	em: { fontStyle: "italic" },
	i: { fontStyle: "italic" },
	cite: { fontStyle: "italic" },
	var: { fontStyle: "italic" },
	dfn: { fontStyle: "italic" },
	address: { fontStyle: "italic" },
	b: { fontWeight: "700" },
	strong: { fontWeight: "700" },
	sup: { verticalAlign: "super" },
	sub: { verticalAlign: "sub" },
	code: { fontFamily: "monospace" },
	kbd: { fontFamily: "monospace" },
	samp: { fontFamily: "monospace" },
	tt: { fontFamily: "monospace" },
	pre: { fontFamily: "monospace", whiteSpace: "pre" },
	listing: { fontFamily: "monospace", whiteSpace: "pre" },
	xmp: { fontFamily: "monospace", whiteSpace: "pre" },
	s: { textDecorationLine: "line-through" },
	strike: { textDecorationLine: "line-through" },
	del: { textDecorationLine: "line-through" },
	center: { textAlign: "center" },
	blockquote: { marginLeft: "40px" },
	dd: { marginLeft: "40px" },
	ul: { paddingLeft: "40px" },
	ol: { paddingLeft: "40px" },
	h1: { fontWeight: "700", fontSize: "2em" },
	h2: { fontWeight: "700", fontSize: "1.5em" },
	h3: { fontWeight: "700", fontSize: "1.17em" },
	h4: { fontWeight: "700" },
	h5: { fontWeight: "700", fontSize: "0.83em" },
	h6: { fontWeight: "700", fontSize: "0.67em" },
	small: { fontSize: "smaller" },
	big: { fontSize: "larger" },
};
for (const tag of BLOCK_TAGS) UA[tag] = { display: "block", ...UA[tag] };

interface Rule {
	selector: string;
	specificity: number;
	order: number;
	decls: Decl[];
}

interface Decl {
	prop: Prop;
	value: string;
	important: boolean;
}

interface Sheet {
	byId: Map<string, Rule[]>;
	byClass: Map<string, Rule[]>;
	byTag: Map<string, Rule[]>;
	universal: Rule[];
}

const PROPS: Record<string, Prop> = {
	display: "display",
	"white-space": "whiteSpace",
	"font-style": "fontStyle",
	"font-weight": "fontWeight",
	"font-variant-caps": "fontVariantCaps",
	"font-variant": "fontVariant",
	"vertical-align": "verticalAlign",
	"font-family": "fontFamily",
	"text-align": "textAlign",
	"margin-left": "marginLeft",
	"padding-left": "paddingLeft",
	"text-indent": "textIndent",
	"font-size": "fontSize",
	direction: "direction",
	"writing-mode": "writingMode",
	"-epub-writing-mode": "writingMode",
	"-webkit-writing-mode": "writingMode",
	"text-decoration-line": "textDecorationLine",
	"text-combine-upright": "textCombineUpright",
	"-epub-text-combine": "textCombineUpright",
	"-webkit-text-combine": "textCombineUpright",
};

function splitTopLevel(input: string, sep: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let quote = "";
	let start = 0;
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
			continue;
		}
		if (c === '"' || c === "'") quote = c;
		else if (c === "(" || c === "[") depth++;
		else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
		else if (c === sep && depth === 0) {
			out.push(input.slice(start, i));
			start = i + 1;
		}
	}
	out.push(input.slice(start));
	return out;
}

/** `margin: 1em 2em` and friends: the left value of a 1-4 value box shorthand. */
function boxLeft(value: string): string {
	const parts = value.trim().split(/\s+/);
	if (parts.length === 4) return parts[3];
	if (parts.length >= 2) return parts[1];
	return parts[0] ?? "";
}

export function parseDeclarations(block: string): Decl[] {
	const out: Decl[] = [];
	for (const part of splitTopLevel(block, ";")) {
		const colon = part.indexOf(":");
		if (colon < 0) continue;
		const name = part.slice(0, colon).trim().toLowerCase();
		let value = part.slice(colon + 1).trim();
		const important = /!\s*important\s*$/i.test(value);
		if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
		if (!value) continue;
		const push = (prop: Prop, v: string) => out.push({ prop, value: v.toLowerCase(), important });
		const prop = PROPS[name];
		if (prop) {
			push(prop, value);
			continue;
		}
		switch (name) {
			case "margin":
				push("marginLeft", boxLeft(value));
				break;
			case "padding":
				push("paddingLeft", boxLeft(value));
				break;
			case "text-decoration":
				push("textDecorationLine", value);
				break;
			case "font":
				for (const word of value.toLowerCase().split(/\s+/)) {
					if (word === "italic" || word === "oblique") push("fontStyle", word);
					else if (word === "bold" || word === "bolder" || /^[1-9]00$/.test(word))
						push("fontWeight", word);
					else if (word === "small-caps") push("fontVariant", word);
				}
				break;
		}
	}
	return out;
}

function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Top-level `selector { declarations }` rules; any `@` rule with a block is skipped whole. */
function parseRules(css: string, startOrder: number): Omit<Rule, "specificity">[] {
	const out: Omit<Rule, "specificity">[] = [];
	const src = stripComments(css);
	let i = 0;
	let order = startOrder;
	while (i < src.length) {
		const open = src.indexOf("{", i);
		if (open < 0) break;
		const prelude = src.slice(i, open).trim();
		let depth = 1;
		let j = open + 1;
		while (j < src.length && depth > 0) {
			if (src[j] === "{") depth++;
			else if (src[j] === "}") depth--;
			j++;
		}
		const body = src.slice(open + 1, j - 1);
		const lastStatement = prelude.lastIndexOf(";");
		const selectorText = lastStatement >= 0 ? prelude.slice(lastStatement + 1).trim() : prelude;
		if (selectorText && !selectorText.startsWith("@")) {
			const decls = parseDeclarations(body);
			if (decls.length > 0) {
				for (const selector of splitTopLevel(selectorText, ",")) {
					const s = selector.trim();
					if (s && !s.includes("::") && !/:(before|after|first-letter|first-line)\b/i.test(s)) {
						out.push({ selector: s, order: order++, decls });
					}
				}
			}
		}
		i = j;
	}
	return out;
}

function specificity(selector: string): number {
	const s = selector.replace(/\[[^\]]*\]/g, () => {
		return " .a";
	});
	const ids = (s.match(/#[\w-]+/g) ?? []).length;
	const cls = (s.match(/\.[\w-]+|:[\w-]+/g) ?? []).length;
	const tags = (s.replace(/[#.:][\w-]+/g, " ").match(/(^|[\s>+~(])[a-zA-Z][\w-]*/g) ?? []).length;
	return ids * 10_000 + cls * 100 + tags;
}

/** The last compound of a selector, which an element must itself match. */
function keyOf(selector: string): { id?: string; cls?: string; tag?: string } {
	const parts = selector.split(/[\s>+~]+/).filter(Boolean);
	const last = (parts[parts.length - 1] ?? "").replace(/\[[^\]]*\]|\([^)]*\)/g, "");
	const id = last.match(/#([\w-]+)/)?.[1];
	if (id) return { id };
	const cls = last.match(/\.([\w-]+)/)?.[1];
	if (cls) return { cls };
	const tag = last.match(/^([a-zA-Z][\w-]*)/)?.[1];
	if (tag) return { tag: tag.toLowerCase() };
	return {};
}

/**
 * Rules one section's cascade reads. Matching costs rules x elements inside a
 * single style lookup the time limit cannot interrupt, so a file cannot buy
 * hours of it; book stylesheets use a few hundred.
 */
const MAX_SHEET_RULES = 20_000;
/** Selectors whose match walks the element's subtree or siblings, which a hostile sheet multiplies. */
const SUBTREE_SELECTOR = /:has\(|:nth-[\w-]*\([^)]*\bof\b/i;

function buildSheet(doc: Document): Sheet {
	const sheet: Sheet = { byId: new Map(), byClass: new Map(), byTag: new Map(), universal: [] };
	const add = (map: Map<string, Rule[]>, key: string, rule: Rule) => {
		const list = map.get(key);
		if (list) list.push(rule);
		else map.set(key, [rule]);
	};
	let order = 0;
	const styles = elementsOf(doc).filter((el) => el.localName.toLowerCase() === "style");
	let kept = 0;
	for (const style of styles) {
		const rules = parseRules(style.textContent ?? "", order);
		order += rules.length;
		for (const raw of rules) {
			if (kept >= MAX_SHEET_RULES) return sheet;
			if (SUBTREE_SELECTOR.test(raw.selector)) continue;
			kept++;
			const rule: Rule = { ...raw, specificity: specificity(raw.selector) };
			const key = keyOf(rule.selector);
			if (key.id) add(sheet.byId, key.id, rule);
			else if (key.cls) add(sheet.byClass, key.cls, rule);
			else if (key.tag) add(sheet.byTag, key.tag, rule);
			else sheet.universal.push(rule);
		}
	}
	return sheet;
}

function matches(el: Element, selector: string): boolean {
	try {
		return el.matches(selector);
	} catch {
		return false;
	}
}

function matchedRules(el: Element, sheet: Sheet): Rule[] {
	const candidates = new Set<Rule>(sheet.universal);
	for (const rule of sheet.byTag.get(el.localName.toLowerCase()) ?? []) candidates.add(rule);
	const id = el.getAttribute("id");
	if (id) for (const rule of sheet.byId.get(id) ?? []) candidates.add(rule);
	for (const cls of (el.getAttribute("class") ?? "").split(/\s+/)) {
		if (cls) for (const rule of sheet.byClass.get(cls) ?? []) candidates.add(rule);
	}
	return [...candidates]
		.filter((rule) => matches(el, rule.selector))
		.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
}

const FONT_SIZE_KEYWORDS: Record<string, number> = {
	"xx-small": 9,
	"x-small": 10,
	small: 13,
	medium: 16,
	large: 18,
	"x-large": 24,
	"xx-large": 32,
};

function lengthPx(value: string, emPx: number): number | null {
	const m = value.trim().match(/^(-?[\d.]+)(px|em|rem|pt|pc|ex|ch|%|in|cm|mm)?$/);
	if (!m) return null;
	const n = Number.parseFloat(m[1]);
	if (!Number.isFinite(n)) return null;
	switch (m[2]) {
		case "em":
			return n * emPx;
		case "ex":
		case "ch":
			return n * emPx * 0.5;
		case "rem":
			return n * 16;
		case "pt":
			return (n * 4) / 3;
		case "pc":
			return n * 16;
		case "in":
			return n * 96;
		case "cm":
			return (n * 96) / 2.54;
		case "mm":
			return (n * 96) / 25.4;
		case "%":
			return null;
		default:
			return n;
	}
}

function fontSizePx(value: string, parentPx: number): number {
	if (value in FONT_SIZE_KEYWORDS) return FONT_SIZE_KEYWORDS[value];
	if (value === "smaller") return parentPx / 1.2;
	if (value === "larger") return parentPx * 1.2;
	const pct = value.match(/^([\d.]+)%$/);
	if (pct) return (Number.parseFloat(pct[1]) / 100) * parentPx;
	return lengthPx(value, parentPx) ?? parentPx;
}

function normalizeWeight(value: string, parent: string): string {
	if (value === "bold") return "700";
	if (value === "normal") return "400";
	if (value === "bolder") return String(Math.min(900, Number.parseInt(parent, 10) + 300));
	if (value === "lighter") return "400";
	return /^\d+$/.test(value) ? value : parent;
}

function normalizeCombine(value: string): string {
	return value === "horizontal" ? "all" : value;
}

function resolve(el: Element, parent: StyleView, sheet: Sheet): StyleView {
	const tag = el.localName.toLowerCase();
	const declared: Partial<Record<Prop, string>> = { ...UA[tag] };
	const dir = el.getAttribute("dir")?.toLowerCase();
	if (dir === "rtl" || dir === "ltr") declared.direction = dir;
	const align = el.getAttribute("align")?.toLowerCase();
	if (align && /^(left|right|center|justify)$/.test(align)) declared.textAlign = align;
	if (el.hasAttribute("hidden")) declared.display = "none";

	const important: Partial<Record<Prop, string>> = {};
	for (const rule of matchedRules(el, sheet)) {
		for (const d of rule.decls) (d.important ? important : declared)[d.prop] = d.value;
	}
	const inline = el.getAttribute("style");
	if (inline)
		for (const d of parseDeclarations(inline))
			(d.important ? important : declared)[d.prop] = d.value;
	Object.assign(declared, important);

	const view = {} as StyleView;
	for (const prop of Object.keys(ROOT) as Prop[]) {
		const value = declared[prop];
		if (value === undefined || value === "inherit") {
			view[prop] = INHERITED.has(prop) || value === "inherit" ? parent[prop] : ROOT[prop];
		} else if (value === "initial" || value === "unset") {
			view[prop] = value === "unset" && INHERITED.has(prop) ? parent[prop] : ROOT[prop];
		} else view[prop] = value;
	}
	if (declared.display === undefined) view.display = "inline";

	const parentPx = Number.parseFloat(parent.fontSize) || 16;
	const sizePx = declared.fontSize !== undefined ? fontSizePx(view.fontSize, parentPx) : parentPx;
	view.fontSize = `${sizePx}px`;
	view.fontWeight = normalizeWeight(view.fontWeight, parent.fontWeight);
	view.textCombineUpright = normalizeCombine(view.textCombineUpright);
	for (const prop of ["marginLeft", "paddingLeft", "textIndent"] as const) {
		view[prop] = `${lengthPx(view[prop], sizePx) ?? 0}px`;
	}
	if (/(^|\s)small-caps(\s|$)/.test(view.fontVariant) && view.fontVariantCaps === "normal") {
		view.fontVariantCaps = "small-caps";
	}
	return view;
}
