import { buildWordIndex } from "@lesefluss/core";
import type { Page } from "@playwright/test";

/**
 * The expected word, from a source the layout and the controller never touch:
 * the reference tokenizer gives each word's text offset, and a Range walk over
 * the rendered canonical text finds which word's first character sits at the
 * viewport top. The rule is the reader's: the first word whose line is at least
 * half below the top edge.
 */
export async function installOracle(page: Page, bookText?: string) {
	const text =
		bookText ??
		(await page.evaluate(
			() => (window as unknown as { harness: { model: { text: string } } }).harness.model.text,
		));
	const starts = charStarts(text);
	// The harness book's words are `w<index>`, so the oracle can check the tokenizer against the DOM.
	await page.evaluate(
		([offsets, oracleText, isLabelled]) => {
			Object.assign(window, {
				__oracleStarts: offsets,
				__oracleText: oracleText,
				__oracleLabelled: isLabelled,
			});
		},
		[starts, text, bookText === undefined] as const,
	);
	return starts.length;
}

/** Each word's first character as a UTF-16 offset into `text`. */
export function charStarts(text: string): number[] {
	const entries = buildWordIndex(text);
	const starts: number[] = [];
	let byte = 0;
	let char = 0;
	for (const { byteOffset } of entries) {
		while (byte < byteOffset) {
			const code = text.codePointAt(char) ?? 0;
			byte += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
			char += code < 0x10000 ? 1 : 2;
		}
		starts.push(char);
	}
	return starts;
}

/**
 * The word at the top of the scroll viewport, or `insetPx` below it (under the browse strip), by the
 * oracle; throws if the DOM disagrees with the tokenizer.
 */
export function oracleTopWord(page: Page, insetPx = 0): Promise<number> {
	return page.evaluate((insetPx) => {
		const w = window as unknown as {
			__oracleStarts: number[];
			__oracleText: string;
			__oracleLabelled: boolean;
		};
		const starts = w.__oracleStarts;
		const text = w.__oracleText;
		const top =
			(document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top + insetPx;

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

		for (const section of document.querySelectorAll<HTMLElement>(".lf-section")) {
			if (section.getBoundingClientRect().bottom <= top) continue;
			const nodes: Text[] = [];
			const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
			for (let n = walker.nextNode(); n; n = walker.nextNode())
				if (!n.parentElement?.closest("[data-nc]")) nodes.push(n as Text);
			const sectionText = nodes.map((n) => n.data).join("");
			const base = text.indexOf(sectionText);
			if (base < 0 || sectionText.length === 0) throw new Error("section text is not in the book");

			const ends: number[] = [];
			let length = 0;
			for (const n of nodes) {
				length += n.data.length;
				ends.push(length);
			}
			const range = document.createRange();
			const middleOf = (offset: number) => {
				const local = offset - base;
				let i = 0;
				while (ends[i] <= local) i++;
				const node = nodes[i];
				const at = local - (ends[i] - node.data.length);
				range.setStart(node, at);
				range.setEnd(node, at + 1);
				const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
				return rect.top + rect.height / 2;
			};

			let lo = firstStartAtOrAfter(base);
			let hi = firstStartAtOrAfter(base + sectionText.length);
			const last = hi;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (middleOf(starts[mid]) >= top) hi = mid;
				else lo = mid + 1;
			}
			if (lo === last) continue;
			if (!w.__oracleLabelled) return lo;
			const token = `w${lo}`;
			const drawn = text.slice(starts[lo], starts[lo] + token.length + 1);
			if (!new RegExp(`^${token}(\\s|$)`).test(drawn))
				throw new Error(`the tokenizer's word ${lo} reads ${JSON.stringify(drawn)}`);
			return lo;
		}
		throw new Error("no word below the viewport top");
	}, insetPx);
}
