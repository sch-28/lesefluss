import { isHostOf } from "./cover-cache.js";

/**
 * Web-novel covers the catalog caches, per provider, by the cover hosts that provider serves
 * them from. A cover outside its provider's hosts is refused, so the cache is no open proxy.
 * AO3 is missing on purpose: its works carry no cover images. A copy of packages/core's list
 * (the catalog image builds without workspace packages); the test holds the two equal.
 */
export const WEB_NOVEL_COVER_HOSTS = {
	royalroad: ["royalroadcdn.com", "royalroad.com"],
	scribblehub: ["scribblehub.com"],
	wuxiaworld: ["wuxiaworld.com"],
} as const satisfies Record<string, readonly string[]>;

export type WebNovelCoverProvider = keyof typeof WEB_NOVEL_COVER_HOSTS;

const MAX_COVER_URL_CHARS = 1024;
const KEY_PREFIX = "web:";

export function isWebNovelCoverProvider(value: string): value is WebNovelCoverProvider {
	return Object.hasOwn(WEB_NOVEL_COVER_HOSTS, value);
}

/**
 * The cover URL, normalised to its path, when it is an https URL on the provider's cover hosts;
 * else null. Query strings are cache busters (Royal Road's `?time=`), which would otherwise
 * store one copy of a cover per edit stamp.
 */
export function webNovelCoverUrl(provider: string, raw: string): string | null {
	if (!isWebNovelCoverProvider(provider) || raw.length > MAX_COVER_URL_CHARS) return null;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
	if (!isHostOf(url.hostname, WEB_NOVEL_COVER_HOSTS[provider])) return null;
	url.hash = "";
	url.search = "";
	return url.href;
}

/** The cache key of a web-novel cover; distinct from catalog book ids (`gutenberg:`, `se:`). */
export function webNovelCoverKey(provider: string, url: string): string {
	return `${KEY_PREFIX}${provider}:${url}`;
}

/** The cover URL a key names, checked again, so the cache never fetches a URL the route refused. */
export async function webNovelCoverUrlOf(key: string): Promise<string | null> {
	if (!key.startsWith(KEY_PREFIX)) return null;
	const rest = key.slice(KEY_PREFIX.length);
	const colon = rest.indexOf(":");
	if (colon < 0) return null;
	return webNovelCoverUrl(rest.slice(0, colon), rest.slice(colon + 1));
}

export const WEB_NOVEL_COVER_HOST_LIST: readonly string[] =
	Object.values(WEB_NOVEL_COVER_HOSTS).flat();
