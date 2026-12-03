import type { Page } from "@playwright/test";
import { charStarts } from "../position/oracle";

/**
 * Word positions in the reader, which draws plain text nodes: the book text
 * (stored, or pieced from the drawn sections in the release build), run
 * through the reference tokenizer, gives each word's character offset, and
 * each rendered section's text is a run of that text (its `data-c` says
 * where), so a text node offset maps to a word and back.
 */
export type WordBox = { word: number; x: number; y: number; width: number; height: number };

export type BookWords = {
	bookId: string;
	/** The word whose text contains `label`: the first one on screen, else the first drawn one. */
	find(label: string): WordBox | null;
	/** The word's first line box, or null when it is not drawn. */
	box(word: number): WordBox | null;
	/** Every line fragment of the word (a hyphen split has two), empty when it is not drawn. */
	fragments(word: number): DOMRect[];
	/** The first and the last word drawn inside `el`. */
	firstIn(el: Element): number | null;
	lastIn(el: Element): number | null;
	/** The scroll view's word at rest: the first word whose line is at least half below the top edge. */
	topWord(): number;
	/** The words on the shown page, by column (left page of a spread first), then top, then left. */
	pageWords(): number[];
	/** The [first, last] words each painted range of `name` covers. */
	paintedWords(name: string): [number, number][];
	/** The word's text as stored, without the whitespace after it. */
	text(word: number): string;
};

declare global {
	interface Window {
		__e2eWords?: BookWords;
	}
}

async function bookText(page: Page, bookId: string): Promise<string> {
	if (!(await page.evaluate(() => !!window.__lesefluss_e2e_db))) return drawnText(page);
	const rows = await page.evaluate(
		(id) =>
			window.__lesefluss_e2e_db?.query(`SELECT content FROM book_content WHERE book_id = '${id}'`),
		bookId,
	);
	const text = rows?.[0]?.content;
	if (typeof text !== "string") throw new Error("the book has no stored text");
	return text;
}

/**
 * The release build (e2e-app) has no database hook: the text is pieced together from
 * the drawn sections at their `data-c` offsets, the gaps between them as line breaks.
 * Word numbers then hold only while the whole book is drawn, as for the small fixture
 * those specs open.
 */
function drawnText(page: Page): Promise<string> {
	return page.evaluate(() => {
		let text = "";
		for (const el of document.querySelectorAll<HTMLElement>(
			"[data-testid=reader-text] .lf-section",
		)) {
			const at = Number(el.dataset.c);
			if (!Number.isFinite(at) || at < text.length)
				throw new Error("a drawn section has no offset");
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			let own = "";
			for (let n = walker.nextNode(); n; n = walker.nextNode())
				if (!n.parentElement?.closest("[data-nc]")) own += (n as Text).data;
			text += "\n".repeat(at - text.length) + own;
		}
		if (!text) throw new Error("the book has no drawn text");
		return text;
	});
}

/** Installs the word map for the open book once per page load. */
export async function installBookWords(page: Page, bookId: string): Promise<void> {
	if (await page.evaluate((id) => window.__e2eWords?.bookId === id, bookId)) return;
	const text = await bookText(page, bookId);
	await page.evaluate(install, { bookId, text, starts: charStarts(text) });
}

function install({ bookId, text, starts }: { bookId: string; text: string; starts: number[] }) {
	type Section = { el: HTMLElement; nodes: Text[]; ends: number[]; base: number; length: number };
	const host = () => document.querySelector<HTMLElement>("[data-testid=reader-text]");

	const sections = (): Section[] =>
		[...(host()?.querySelectorAll<HTMLElement>(".lf-section") ?? [])].map((el) => {
			const nodes: Text[] = [];
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let n = walker.nextNode(); n; n = walker.nextNode())
				if (!n.parentElement?.closest("[data-nc]")) nodes.push(n as Text);
			const sectionText = nodes.map((n) => n.data).join("");
			const stamped = Number(el.dataset.c);
			const isStamped = Number.isFinite(stamped) && text.startsWith(sectionText, stamped);
			const base = isStamped ? stamped : text.indexOf(sectionText);
			if (base < 0) throw new Error("a drawn section's text is not in the book");
			if (!isStamped && sectionText && text.indexOf(sectionText, base + 1) >= 0)
				throw new Error("an unstamped section's text occurs twice in the book");
			const ends: number[] = [];
			let length = 0;
			for (const n of nodes) {
				length += n.data.length;
				ends.push(length);
			}
			return { el, nodes, ends, base, length };
		});

	const firstStartAtOrAfter = (offset: number) => {
		let lo = 0;
		let hi = starts.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (starts[mid] < offset) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	};
	const wordOfChar = (offset: number) => Math.max(0, firstStartAtOrAfter(offset + 1) - 1);

	const rangeOf = (word: number, within = sections()): Range | null => {
		const start = starts[word];
		if (start === undefined) return null;
		const s = within.find((x) => start >= x.base && start < x.base + x.length);
		if (!s) return null;
		const local = start - s.base;
		let i = 0;
		while (s.ends[i] <= local) i++;
		const node = s.nodes[i];
		const at = local - (s.ends[i] - node.data.length);
		const rest = node.data.slice(at).search(/\s/);
		const range = document.createRange();
		range.setStart(node, at);
		range.setEnd(node, rest < 0 ? node.data.length : at + Math.max(rest, 1));
		return range;
	};

	const shown = (node: Node) => !node.parentElement?.closest("[hidden]");

	const boxOf = (word: number, range: Range | null): WordBox | null => {
		if (!range || !shown(range.startContainer)) return null;
		const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
		if (r.width === 0 && r.height === 0) return null;
		return { word, x: r.left, y: r.top, width: r.width, height: r.height };
	};

	const charOf = (node: Node, offset: number, within: Section[]) => {
		for (const s of within) {
			const i = s.nodes.indexOf(node as Text);
			if (i >= 0) return s.base + s.ends[i] - s.nodes[i].data.length + offset;
		}
		return null;
	};

	const inView = (b: WordBox) => {
		const frame = host()?.getBoundingClientRect();
		if (!frame) return false;
		const x = b.x + b.width / 2;
		const y = b.y + b.height / 2;
		return x >= frame.left && x <= frame.right && y >= frame.top && y <= frame.bottom;
	};

	const api: BookWords = {
		bookId,
		find(label) {
			const all = sections();
			const found: WordBox[] = [];
			for (const s of all) {
				const sectionText = s.nodes.map((n) => n.data).join("");
				for (
					let at = sectionText.indexOf(label);
					at >= 0;
					at = sectionText.indexOf(label, at + 1)
				) {
					const word = wordOfChar(s.base + at);
					const b = boxOf(word, rangeOf(word, [s]));
					if (b) found.push(b);
				}
			}
			return found.find(inView) ?? found[0] ?? null;
		},
		box: (word) => boxOf(word, rangeOf(word)),
		fragments(word) {
			const range = rangeOf(word);
			if (!range || !shown(range.startContainer)) return [];
			return [...range.getClientRects()].filter((r) => r.width > 0);
		},
		firstIn(el) {
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const all = sections();
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const lead = (n as Text).data.search(/\S/);
				if (lead < 0) continue;
				const char = charOf(n, lead, all);
				if (char !== null) return wordOfChar(char);
			}
			return null;
		},
		lastIn(el) {
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const all = sections();
			let last: number | null = null;
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const tail = (n as Text).data.trimEnd().length - 1;
				if (tail < 0) continue;
				const char = charOf(n, tail, all);
				if (char !== null) last = wordOfChar(char);
			}
			return last;
		},
		topWord() {
			const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top;
			for (const s of sections()) {
				if (s.el.getBoundingClientRect().bottom <= top) continue;
				let lo = firstStartAtOrAfter(s.base);
				let hi = firstStartAtOrAfter(s.base + s.length);
				const last = hi;
				const middle = (word: number) => {
					const r = rangeOf(word, [s]);
					const rect = r?.getClientRects()[0] ?? r?.getBoundingClientRect();
					return rect ? rect.top + rect.height / 2 : Number.NEGATIVE_INFINITY;
				};
				while (lo < hi) {
					const mid = (lo + hi) >> 1;
					if (middle(mid) >= top) hi = mid;
					else lo = mid + 1;
				}
				if (lo < last) return lo;
			}
			throw new Error("no word below the viewport top");
		},
		pageWords() {
			const clip = document.querySelector<HTMLElement>(".lf-pages-clip");
			if (!clip) return [];
			const box = clip.getBoundingClientRect();
			const chunk = clip.querySelector<HTMLElement>(".lf-chunk:not([hidden])");
			const style = chunk ? getComputedStyle(chunk) : null;
			const columns = Number.parseInt(style?.columnCount ?? "", 10) || 1;
			const gap = Number.parseFloat(style?.columnGap ?? "") || 0;
			const stride = (box.width + gap) / columns;
			const found: { word: number; column: number; top: number; left: number }[] = [];
			for (const s of sections()) {
				const last = firstStartAtOrAfter(s.base + s.length);
				for (let word = firstStartAtOrAfter(s.base); word < last; word++) {
					const b = boxOf(word, rangeOf(word, [s]));
					if (!b) continue;
					const x = b.x + b.width / 2;
					const y = b.y + b.height / 2;
					if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
					found.push({ word, column: Math.floor((x - box.left) / stride), top: b.y, left: b.x });
				}
			}
			found.sort((a, b) => a.column - b.column || a.top - b.top || a.left - b.left);
			return found.map((f) => f.word);
		},
		text: (word) => text.slice(starts[word], starts[word + 1] ?? text.length).trim(),
		paintedWords(name) {
			const set = CSS.highlights.get(name);
			if (!set) return [];
			const all = sections();
			const out: [number, number][] = [];
			for (const r of set as unknown as Iterable<AbstractRange>) {
				const from = charOf(r.startContainer, r.startOffset, all);
				const to = charOf(r.endContainer, Math.max(0, r.endOffset - 1), all);
				if (from !== null && to !== null) out.push([wordOfChar(from), wordOfChar(to)]);
			}
			return out;
		},
	};
	window.__e2eWords = api;
}
