/**
 * The hosts the web-novel scrapers fetch from, by provider id. The desktop's
 * main process fetches nothing else for the scrapers (LESE-357); a provider
 * added to the app's registry needs its hosts here.
 */
export const SERIAL_PROVIDER_HOSTS = {
	ao3: ["archiveofourown.org", "www.archiveofourown.org"],
	royalroad: ["www.royalroad.com", "royalroad.com"],
	scribblehub: ["www.scribblehub.com", "scribblehub.com"],
	wuxiaworld: ["www.wuxiaworld.com", "wuxiaworld.com"],
} as const satisfies Record<string, readonly string[]>;

const SERIAL_HOSTS: ReadonlySet<string> = new Set(Object.values(SERIAL_PROVIDER_HOSTS).flat());

/** An http(s) URL on a scraper provider's host, on its default port and without userinfo; else null. */
export function serialFetchUrl(raw: string): URL | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	if (url.username || url.password || url.port) return null;
	return SERIAL_HOSTS.has(url.hostname) ? url : null;
}

export type SerialPost = { body: string; contentType: string };

/**
 * The one POST a scraper sends: ScribbleHub's chapter-list pagination. Mirrors
 * `validateArticlePost` in apps/catalog/src/routes/proxy.ts (the catalog cannot
 * import this package); change both together. Stricter on purpose: no query
 * string, and no default content type. Returns the rebuilt body, or null.
 */
export function serialPostAllowed(
	url: URL,
	body: string | undefined,
	contentType: string | undefined,
): SerialPost | null {
	if (
		url.protocol !== "https:" ||
		url.hostname !== "www.scribblehub.com" ||
		url.pathname !== "/wp-admin/admin-ajax.php" ||
		url.search
	) {
		return null;
	}
	if (!/^application\/x-www-form-urlencoded\b/i.test(contentType ?? "")) return null;
	const params = new URLSearchParams(body ?? "");
	if (params.get("action") !== "wi_getreleases_pagination") return null;
	const pageRaw = params.get("pagenum") ?? "";
	const postId = params.get("mypostid") ?? "";
	if (!/^\d{1,4}$/.test(pageRaw) || !/^\d{1,12}$/.test(postId)) return null;
	const page = Number(pageRaw);
	if (page < 1 || page > 1000) return null;
	return {
		body: new URLSearchParams({
			action: "wi_getreleases_pagination",
			pagenum: String(page),
			mypostid: postId,
		}).toString(),
		contentType: "application/x-www-form-urlencoded",
	};
}
