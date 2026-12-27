import { COLLECTION_NAME_MAX } from "@lesefluss/core";
import type { DomParserLike } from "../types";
import { READING_LIST_MAX_ENTRIES } from "./cbl";
import { READING_ORDER_LINE_MAX } from "./comic-issues";

/** A reading order page boiled down to the lines `parseReadingOrderText` reads. */
export type ReadingOrderPage = { name: string; lines: string[] };

/** Hosts whose reading order pages this reader understands; the server fetches only these. */
export const READING_ORDER_HOSTS = ["comicbookreadingorders.com", "www.comicbookreadingorders.com"];

const ownText = (element: Element): string =>
	Array.from(element.childNodes)
		.filter((node) => !(node.nodeType === 1 && (node as Element).classList.contains("sr")))
		.map((node) => node.textContent ?? "")
		.join("")
		.replace(/\s+/g, " ")
		.trim();

function pageName(doc: Document): string {
	const heading = doc.querySelector("h1")?.textContent ?? "";
	const title = (doc.querySelector("title")?.textContent ?? "").split(" | ")[0];
	return (heading || title).replace(/\s+/g, " ").trim().slice(0, COLLECTION_NAME_MAX);
}

/**
 * Lines of a comicbookreadingorders.com list: one per issue row
 * ("Dark Reign: New Nation #1 (2009)") and one per event row ("Infinity
 * (Event)"); note rows are left out. Empty when the page holds no list.
 */
export function readingOrderPageLines(html: string, domParser: DomParserLike): ReadingOrderPage {
	const doc = domParser.parseFromString(html, "text/html");
	const lines: string[] = [];
	for (const row of Array.from(doc.querySelectorAll("ol.issues > li"))) {
		if (row.classList.contains("issue")) {
			const title = row.querySelector(".issue-title");
			if (!title) continue;
			const year = row.querySelector(".year")?.textContent?.trim() ?? "";
			lines.push(`${ownText(title)} ${year}`.trim().slice(0, READING_ORDER_LINE_MAX));
		} else if (row.classList.contains("evrow")) {
			const event = row.querySelector(".ev-line a")?.textContent?.replace(/\s+/g, " ").trim();
			if (event) lines.push(`${event.slice(0, READING_ORDER_LINE_MAX - 8)} (Event)`);
		}
		if (lines.length > READING_LIST_MAX_ENTRIES) break;
	}
	return { name: pageName(doc), lines };
}
