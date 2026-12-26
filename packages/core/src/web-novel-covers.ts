/**
 * The hosts each web-novel provider serves covers from; the catalog's cover cache
 * takes covers from these alone. The catalog build has no workspace packages, so
 * apps/catalog keeps a copy, held equal by its web-novel-covers test.
 * AO3 is missing on purpose: its works carry no cover images.
 */
export const WEB_NOVEL_COVER_HOSTS = {
	royalroad: ["royalroadcdn.com", "royalroad.com"],
	scribblehub: ["scribblehub.com"],
	wuxiaworld: ["wuxiaworld.com"],
} as const satisfies Record<string, readonly string[]>;

export type WebNovelCoverProvider = keyof typeof WEB_NOVEL_COVER_HOSTS;

/** The provider whose cover hosts serve this https URL, else null. */
export function webNovelCoverProvider(url: string): WebNovelCoverProvider | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:") return null;
	const host = parsed.hostname.toLowerCase();
	for (const [provider, hosts] of Object.entries(WEB_NOVEL_COVER_HOSTS)) {
		if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
			return provider as WebNovelCoverProvider;
		}
	}
	return null;
}
