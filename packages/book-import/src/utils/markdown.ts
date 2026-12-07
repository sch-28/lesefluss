/**
 * A small Markdown reader for the book-format importer: ATX and setext
 * headings, paragraphs with hard breaks, emphasis, strong, strikethrough,
 * inline and fenced or indented code, lists, block quotes, rules, links,
 * images and GFM tables. It builds DOM nodes and never parses a string as
 * HTML, so raw HTML in the file is kept as the text it is.
 */
export function appendMarkdown(source: string, parent: Element): void {
	const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
	appendBlocks(lines, parent, 0);
}

/** Deeper than this, quotes and lists are read as paragraphs, so a hostile file cannot recurse without end. */
const MAX_NESTING = 24;

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
/** Tested on the trimmed line: a trailing `[ \t]*$` here backtracks quadratically on a long run of spaces. */
const TABLE_DELIMITER = /^\|?[ \t]*:?-+:?(?:[ \t]*\|[ \t]*:?-+:?)*[ \t]*\|?$/;

const isBlank = (line: string) => line.trim() === "";

function appendBlocks(lines: string[], parent: Element, depth: number): void {
	const doc = parent.ownerDocument;
	const el = (tag: string) => parent.appendChild(doc.createElement(tag));
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (isBlank(line)) {
			i++;
			continue;
		}
		const fence = line.match(FENCE);
		if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) {
			const close = new RegExp(`^ {0,3}${fence[2][0]}{${fence[2].length},}[ \\t]*$`);
			const body: string[] = [];
			i++;
			while (i < lines.length && !close.test(lines[i]))
				body.push(stripIndent(lines[i++], fence[1].length));
			i++;
			el("pre").appendChild(doc.createElement("code")).textContent = body.join("\n");
			continue;
		}
		if (/^ {4}/.test(line)) {
			const body: string[] = [];
			while (i < lines.length && (/^ {4}/.test(lines[i]) || isBlank(lines[i])))
				body.push(lines[i++].slice(4));
			while (body.length && isBlank(body[body.length - 1])) body.pop();
			el("pre").appendChild(doc.createElement("code")).textContent = body.join("\n");
			continue;
		}
		const atx = line.match(ATX);
		if (atx) {
			appendInline(headingText(atx[2] ?? ""), el(`h${atx[1].length}`));
			i++;
			continue;
		}
		if (RULE.test(line)) {
			el("hr");
			i++;
			continue;
		}
		if (QUOTE.test(line) && depth < MAX_NESTING) {
			const body: string[] = [];
			while (i < lines.length && !isBlank(lines[i])) body.push(lines[i++].replace(QUOTE, ""));
			appendBlocks(body, el("blockquote"), depth + 1);
			continue;
		}
		const item = line.match(LIST_ITEM);
		if (item && depth < MAX_NESTING) {
			i = appendList(lines, i, parent, depth);
			continue;
		}
		if (line.includes("|") && i + 1 < lines.length && TABLE_DELIMITER.test(lines[i + 1].trim())) {
			i = appendTable(lines, i, el("table"));
			continue;
		}
		const paragraph: string[] = [line];
		i++;
		while (i < lines.length && !isBlank(lines[i])) {
			const setext = lines[i].match(SETEXT);
			if (setext) {
				appendInline(paragraph.join(" ").trim(), el(setext[1][0] === "=" ? "h1" : "h2"));
				paragraph.length = 0;
				i++;
				break;
			}
			if (startsBlock(lines[i])) break;
			paragraph.push(lines[i++]);
		}
		if (paragraph.length) appendParagraph(paragraph, el("p"));
	}
}

/** The heading's text without its optional closing run of `#`. */
function headingText(raw: string): string {
	const text = raw.trimEnd();
	let k = text.length;
	while (k > 0 && text[k - 1] === "#") k--;
	if (k === 0) return "";
	return k < text.length && (text[k - 1] === " " || text[k - 1] === "\t")
		? text.slice(0, k).trimEnd()
		: text;
}

function startsBlock(line: string): boolean {
	return (
		ATX.test(line) ||
		RULE.test(line) ||
		QUOTE.test(line) ||
		FENCE.test(line) ||
		LIST_ITEM.test(line)
	);
}

function stripIndent(line: string, n: number): string {
	let k = 0;
	while (k < n && line[k] === " ") k++;
	return line.slice(k);
}

/** Lines of one list; an item's content is every following line indented past its marker. */
function appendList(lines: string[], start: number, parent: Element, depth: number): number {
	const doc = parent.ownerDocument;
	const first = lines[start].match(LIST_ITEM) as RegExpMatchArray;
	const ordered = /\d/.test(first[2]);
	const list = parent.appendChild(doc.createElement(ordered ? "ol" : "ul"));
	if (ordered) {
		const n = Number.parseInt(first[2], 10);
		if (n !== 1) list.setAttribute("start", String(n));
	}
	let i = start;
	while (i < lines.length) {
		const m = lines[i].match(LIST_ITEM);
		if (!m || /\d/.test(m[2]) !== ordered) break;
		const indent = m[0].length || m[1].length + m[2].length + 1;
		const body = [lines[i].slice(m[0].length)];
		i++;
		while (i < lines.length) {
			const next = lines[i];
			if (isBlank(next)) {
				if (i + 1 < lines.length && lines[i + 1].startsWith(" ".repeat(indent))) {
					body.push("");
					i++;
					continue;
				}
				break;
			}
			if (next.startsWith(" ".repeat(indent))) body.push(next.slice(indent));
			else if (!startsBlock(next)) body.push(next);
			else break;
			i++;
		}
		appendBlocks(body, list.appendChild(doc.createElement("li")), depth + 1);
		while (
			i < lines.length &&
			isBlank(lines[i]) &&
			i + 1 < lines.length &&
			LIST_ITEM.test(lines[i + 1])
		)
			i++;
	}
	return i;
}

function appendTable(lines: string[], start: number, table: Element): number {
	const doc = table.ownerDocument;
	const cells = (line: string) =>
		line
			.trim()
			.replace(/^\|/, "")
			.replace(/(?<!\\)\|$/, "")
			.split(/(?<!\\)\|/)
			.map((cell) => cell.trim().replace(/\\\|/g, "|"));
	const row = (parent: Element, values: string[], tag: "th" | "td") => {
		const tr = parent.appendChild(doc.createElement("tr"));
		for (const value of values) appendInline(value, tr.appendChild(doc.createElement(tag)));
	};
	row(table.appendChild(doc.createElement("thead")), cells(lines[start]), "th");
	const body = table.appendChild(doc.createElement("tbody"));
	let i = start + 2;
	while (i < lines.length && !isBlank(lines[i]) && lines[i].includes("|"))
		row(body, cells(lines[i++]), "td");
	return i;
}

/** Two trailing spaces or a backslash end a line with a break; any other line end is a space. */
function appendParagraph(lines: string[], p: Element): void {
	lines.forEach((line, n) => {
		const last = n === lines.length - 1;
		const hard = !last && (line.endsWith("  ") || line.endsWith("\\"));
		const text = line.trim().replace(/\\$/, last ? "\\" : "");
		appendInline(hard || last ? text : `${text} `, p);
		if (hard) p.appendChild(p.ownerDocument.createElement("br"));
	});
}

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~<>"']/;
const AUTOLINK = /<(https?:\/\/[^\s<>]{1,2000})>/iy;
/** How far a closing delimiter is looked for; a longer span stays literal. */
const SPAN_WINDOW = 4000;
/**
 * Characters the closer searches of one paragraph may read, per character of
 * it. Past that its openers stay literal, so a paragraph of unmatched openers
 * costs a small multiple of its length rather than SPAN_WINDOW per opener.
 */
const SCAN_BUDGET_PER_CHAR = 16;

interface ScanBudget {
	left: number;
}

function scanEnd(text: string, from: number, budget: ScanBudget): number {
	return Math.min(text.length, from + Math.min(SPAN_WINDOW, budget.left));
}

function findWithin(text: string, needle: string, from: number, budget: ScanBudget): number {
	const end = scanEnd(text, from, budget);
	const k = text.slice(from, end).indexOf(needle);
	budget.left -= k < 0 ? end - from : k;
	return k < 0 ? -1 : from + k;
}

/** Appends `text` read as inline Markdown; an opener without its closer stays literal text. */
function appendInline(
	text: string,
	parent: Element,
	depth = 0,
	budget: ScanBudget = { left: SCAN_BUDGET_PER_CHAR * text.length },
): void {
	const doc = parent.ownerDocument;
	let plain = "";
	const flush = () => {
		if (plain) parent.appendChild(doc.createTextNode(plain));
		plain = "";
	};
	const nested = (tag: string, inner: string) => {
		flush();
		const el = parent.appendChild(doc.createElement(tag));
		if (depth < MAX_NESTING) appendInline(inner, el, depth + 1, budget);
		else el.textContent = inner;
		return el;
	};
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
			plain += text[i + 1];
			i += 2;
			continue;
		}
		if (c === "`") {
			let run = 1;
			while (text[i + run] === "`") run++;
			const fence = "`".repeat(run);
			const end = findWithin(text, fence, i + run, budget);
			if (end > 0) {
				flush();
				const raw = text.slice(i + run, end);
				const code =
					raw.length > 2 && raw.startsWith(" ") && raw.endsWith(" ") ? raw.slice(1, -1) : raw;
				parent.appendChild(doc.createElement("code")).textContent = code;
				i = end + run;
				continue;
			}
			plain += fence;
			i += run;
			continue;
		}
		AUTOLINK.lastIndex = i;
		const auto = c === "<" ? AUTOLINK.exec(text) : null;
		if (auto) {
			flush();
			const a = parent.appendChild(doc.createElement("a"));
			a.setAttribute("href", auto[1]);
			a.textContent = auto[1];
			i += auto[0].length;
			continue;
		}
		if (c === "[" || (c === "!" && text[i + 1] === "[")) {
			const link = readLink(text, c === "!" ? i + 1 : i, budget);
			if (link) {
				if (c === "!") {
					flush();
					const img = parent.appendChild(doc.createElement("img"));
					img.setAttribute("src", link.href);
					img.setAttribute("alt", link.label);
				} else {
					nested("a", link.label).setAttribute("href", link.href);
				}
				i = link.end;
				continue;
			}
		}
		const pair = text.slice(i, i + 2);
		if (pair === "**" || pair === "__" || pair === "~~") {
			const end = findWithin(text, pair, i + 2, budget);
			if (end > i + 2) {
				nested(pair === "~~" ? "del" : "strong", text.slice(i + 2, end));
				i = end + 2;
				continue;
			}
		}
		if ((c === "*" || c === "_") && text[i + 1] && text[i + 1] !== " " && text[i + 1] !== c) {
			const opensWord = c === "*" || !/\w/.test(text[i - 1] ?? "");
			const end = opensWord ? closingEmphasis(text, i + 1, c, budget) : -1;
			if (end > 0) {
				nested("em", text.slice(i + 1, end));
				i = end + 1;
				continue;
			}
		}
		plain += c;
		i++;
	}
	flush();
}

function closingEmphasis(text: string, from: number, c: string, budget: ScanBudget): number {
	const end = scanEnd(text, from, budget);
	for (let k = from; k < end; k++) {
		if (text[k] === "\\") {
			k++;
			continue;
		}
		if (text[k] !== c || text[k - 1] === " ") continue;
		if (text[k + 1] === c) {
			k++;
			continue;
		}
		if (c === "_" && /\w/.test(text[k + 1] ?? "")) continue;
		budget.left -= k - from;
		return k;
	}
	budget.left -= end - from;
	return -1;
}

/** `[label](href "title")` from `start` at its `[`, or null when it is not one. */
function readLink(
	text: string,
	start: number,
	budget: ScanBudget,
): { label: string; href: string; end: number } | null {
	let depth = 0;
	let close = -1;
	const scanned = scanEnd(text, start, budget);
	for (let k = start; k < scanned; k++) {
		if (text[k] === "\\") k++;
		else if (text[k] === "[") depth++;
		else if (text[k] === "]" && --depth === 0) {
			close = k;
			break;
		}
	}
	budget.left -= (close < 0 ? scanned : close) - start;
	if (close < 0 || text[close + 1] !== "(") return null;
	const end = closingParen(text, close + 2, budget);
	if (end < 0) return null;
	const target = text.slice(close + 2, end).trim();
	const href = (target.match(/^<([^>]*)>/)?.[1] ?? target.split(/\s+/)[0] ?? "").trim();
	return { label: text.slice(start + 1, close), href, end: end + 1 };
}

/** The `)` that closes a link destination; balanced parentheses inside it stay part of it, as in CommonMark. */
function closingParen(text: string, from: number, budget: ScanBudget): number {
	let depth = 0;
	const end = scanEnd(text, from, budget);
	let k = from;
	for (; k < end; k++) {
		if (text[k] === "\\") k++;
		else if (text[k] === "(") depth++;
		else if (text[k] === ")" && depth-- === 0) break;
		else if (text[k] === "\n" && text[k + 1] === "\n") {
			k = end;
			break;
		}
	}
	budget.left -= Math.min(k, end) - from;
	return k < end ? k : -1;
}
