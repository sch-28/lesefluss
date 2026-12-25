import { WIKIPEDIA_SUMMARY_SOURCE } from "@lesefluss/core";
import { z } from "zod";

export type WikipediaSummary =
	| { kind: "article"; title: string; extract: string; url: string }
	| { kind: "ambiguous"; title: string; url: string }
	| { kind: "none" };

const SummarySchema = z.object({
	type: z.string(),
	title: z.string(),
	titles: z.object({ canonical: z.string() }).optional(),
	extract: z.string().optional(),
});

/** Languages whose edition is not on their own code's subdomain. */
const EDITION_OF: Record<string, string> = { nb: "no", fil: "tl", yue: "zh-yue" };

/** A language edition's subdomain; anything that is not a plain language code reads English. */
export function wikipediaEdition(lang: string | null | undefined): string {
	const primary = lang?.trim().toLowerCase().split(/[-_]/)[0] ?? "";
	if (!/^[a-z]{2,3}$/.test(primary)) return "en";
	return EDITION_OF[primary] ?? primary;
}

const origin = (edition: string) => WIKIPEDIA_SUMMARY_SOURCE.replace("*", edition);
const siteOf = (edition: string) => `https://${edition}.wikipedia.org`;
const pathTitle = (title: string) => encodeURIComponent(title.trim().replace(/ /g, "_"));

export function wikipediaArticleUrl(edition: string, title: string): string {
	return `${siteOf(edition)}/wiki/${pathTitle(title)}`;
}

/** Wikipedia's own search, which jumps straight to an article whose title matches. */
export function wikipediaSearchUrl(edition: string, text: string): string {
	return `${siteOf(edition)}/w/index.php?search=${encodeURIComponent(text)}`;
}

/**
 * The summary of the article titled `text` on one language edition. Only the text leaves the
 * device: no cookies, no referrer, no header naming the book or the user.
 */
export async function fetchWikipediaSummary(params: {
	text: string;
	edition: string;
	signal?: AbortSignal;
}): Promise<WikipediaSummary> {
	const { text, edition, signal } = params;
	const res = await fetch(`${origin(edition)}${pathTitle(text)}`, {
		signal,
		credentials: "omit",
		referrerPolicy: "no-referrer",
	});
	// A 400 is a text MediaWiki cannot take as a title, e.g. one with "[" or "|" in it.
	if (res.status >= 400 && res.status < 500) return { kind: "none" };
	if (!res.ok) throw new Error(`Wikipedia summary failed (${res.status})`);
	const body = SummarySchema.parse(await res.json());
	const title = body.titles?.canonical ?? body.title;
	const url = wikipediaArticleUrl(edition, title);
	if (body.type === "disambiguation") return { kind: "ambiguous", title: body.title, url };
	const extract = body.extract?.trim();
	if (!extract) return { kind: "none" };
	return { kind: "article", title: body.title, extract, url };
}
