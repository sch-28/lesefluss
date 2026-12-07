import { fetchHtml } from "../fetch";
import type {
	ChapterFetchResult,
	ChapterRef,
	SearchResult,
	SerialScraper,
	SeriesMetadata,
} from "../types";
import {
	extractParagraphs,
	extractScriptAssignment,
	parseHtml,
	stripHidden,
	stripTags,
} from "../utils/html";
import { platformThrottleMs, throttle } from "../utils/throttle";

const PROVIDER_ID = "wuxiaworld" as const;
const THROTTLE_MS = platformThrottleMs(1_000, 2_000);

const HOST = "www.wuxiaworld.com";
/** Bare domain — `canHandle` accepts both `www.` and the apex. */
const HOST_BARE = "wuxiaworld.com";
const ORIGIN = `https://${HOST}`;

/**
 * `canHandle` matches `/novel/{slug}` plus any deeper path within it (novel
 * root, the `/chapters` subpage, or chapter URLs). Excludes listing pages
 * like `/novels/`.
 */
const NOVEL_PATH_RE = /^\/novel\/[a-z0-9-]+/i;

const PATHS = {
	/**
	 * The `/chapters` subpage embeds the same series metadata as the novel
	 * root AND the full `chapterGroups` structure with `from`/`to` integer
	 * ranges. We use it for both `fetchSeriesMetadata` and `fetchChapterList`
	 * so a series import is two requests instead of one-per-chapter.
	 */
	novelChapters: (slug: string) => `${ORIGIN}/novel/${slug}/chapters`,
	chapter: (novelSlug: string, chapterSlug: string) =>
		`${ORIGIN}/novel/${novelSlug}/${chapterSlug}`,
	/**
	 * First-party JSON search endpoint. Returns `{ items: WwSearchItem[] }`.
	 * The v2 prefix was removed server-side; the live path is /api/novels/search.
	 */
	search: (query: string) => `${ORIGIN}/api/novels/search?query=${encodeURIComponent(query)}`,
	/**
	 * WW's `/novels` SPA page SSR-embeds a React Query payload at
	 * `__REACT_QUERY_STATE__` whose `["novels", …]` query holds the rendered
	 * novel list with `trendingScore` per item. The empty-query JSON search
	 * endpoint returns `{ items: [] }` so we scrape the SSR'd state instead.
	 */
	novelsListing: () => `${ORIGIN}/novels`,
} as const;

/**
 * WW is a Next.js + Tailwind SPA, so DOM selectors are minimal — almost
 * everything we need is in the embedded `__REACT_QUERY_STATE__` blob (see
 * `extractScriptAssignment`). The only DOM selector that survives across
 * page rewrites is the chapter-content container, kept as a fallback for
 * `fetchChapterContent` if the JSON path ever moves.
 */
const SELECTORS = {
	chapterContent: "div.chapter-content",
} as const;

/**
 * Shape of a single item in the `/api/novels/search` JSON response. Only
 * the fields we consume are typed; extras are ignored.
 */
type WwSearchItem = {
	name?: string;
	slug?: string;
	coverUrl?: string | null;
	synopsis?: string | null;
	chapterCount?: number | null;
};

/**
 * Subset of the React Query state we actually consume. Other queries and
 * fields exist; we narrow with `unknown` + runtime guards rather than typing
 * the whole tree.
 */
type WwNovelItem = {
	name?: string;
	slug?: string;
	authorName?: { value?: string | null } | null;
	synopsis?: { value?: string | null } | null;
	coverUrl?: { value?: string | null } | null;
	trendingScore?: number | null;
	chapterInfo?: {
		chapterCount?: { value?: number | null } | null;
		firstChapter?: { slug?: string | null; number?: { units?: number | null } | null } | null;
		latestChapter?: { slug?: string | null; number?: { units?: number | null } | null } | null;
		chapterGroups?: WwChapterGroup[];
	} | null;
};

type WwChapterGroup = {
	title?: string | null;
	order?: number;
	fromChapterNumber?: { units?: number | null } | null;
	toChapterNumber?: { units?: number | null } | null;
};

type WwChapterItem = {
	name?: string;
	slug?: string;
	karmaInfo?: { isKarmaRequired?: boolean } | null;
	content?: { value?: string | null } | null;
};

type WwReactQueryState = {
	queries?: Array<{
		queryKey?: unknown;
		state?: { data?: { item?: unknown } | null } | null;
	}>;
};

/**
 * Find the React Query payload whose `queryKey[0]` matches `prefix` and
 * return its `state.data.item`, narrowed to the caller-provided shape. Used
 * by both metadata and chapter extraction — they consume different queries
 * from the same blob, but the find-then-pluck dance is identical.
 *
 * Returns `null` if the assignment is missing, the matching query isn't
 * present, or its data has no `item` field.
 */
function findQueryItem<T>(doc: Document, prefix: string): T | null {
	const state = extractScriptAssignment(doc, "__REACT_QUERY_STATE__") as WwReactQueryState | null;
	const query = state?.queries?.find(
		(q) => Array.isArray(q.queryKey) && (q.queryKey as unknown[])[0] === prefix,
	);
	const item = query?.state?.data?.item;
	return (item as T) ?? null;
}

/**
 * `/novels` listings embed paginated items at `state.data.pages[N].items`,
 * not a single `state.data.item`. This pulls the flattened item list across
 * all pages, narrowed to the caller-provided shape.
 */
function findQueryItems<T>(doc: Document, prefix: string): T[] {
	const state = extractScriptAssignment(doc, "__REACT_QUERY_STATE__") as WwReactQueryState | null;
	const query = state?.queries?.find(
		(q) => Array.isArray(q.queryKey) && (q.queryKey as unknown[])[0] === prefix,
	);
	const data = query?.state?.data as { pages?: Array<{ items?: unknown[] }> } | null | undefined;
	const pages = data?.pages ?? [];
	return pages.flatMap((p) => (Array.isArray(p?.items) ? (p.items as T[]) : []));
}

/**
 * Resolve any WW URL to the canonical novel-root slug.
 *   /novel/martial-world                         → "martial-world"
 *   /novel/martial-world/chapters                → "martial-world"
 *   /novel/martial-world/mw-chapter-1            → "martial-world"
 */
function novelSlugFromUrl(url: string): string {
	const m = new URL(url).pathname.match(/^\/novel\/([a-z0-9-]+)/i);
	if (!m) throw new Error("WUXIAWORLD_URL_NOT_A_NOVEL");
	return m[1];
}

/**
 * Derive the per-novel chapter-slug prefix from `firstChapter.slug` by
 * stripping the trailing `-N`. Example: `mw-chapter-0` → `mw-chapter-`.
 * Returns `null` if the slug doesn't end in a number, in which case
 * synthesis is impossible and `fetchChapterList` falls back to a single
 * placeholder ref pointing at the novel root.
 */
function deriveChapterSlugPrefix(firstChapterSlug: string | null | undefined): string | null {
	if (!firstChapterSlug) return null;
	const m = firstChapterSlug.match(/^(.*-)\d+$/);
	return m ? m[1] : null;
}

/**
 * Build the synthesized chapter list from the `chapterGroups` ranges,
 * clamped by the published `firstChapter` / `latestChapter` bounds.
 *
 * Some novels use a single sentinel group like `from: 0, to: 9999` that
 * covers the whole book, regardless of how many chapters actually exist.
 * Without clamping, the synthesizer would happily emit 10 000 ghost rows
 * for a 1 357-chapter novel. The bounds give us the real published span;
 * each group's range is intersected with that span so sentinel values get
 * trimmed back to reality.
 *
 * The first/last chapter slugs are taken verbatim from `firstChapter` /
 * `latestChapter` rather than synthesized: WW occasionally numbers the
 * first chapter from 0 (e.g. `tlphr-chapter-0` for "Chapter 1") while the
 * rest of the book is aligned, and trusting the published slug at the
 * endpoints avoids a guaranteed 404 on chapter 1.
 *
 * Numbering is integer `units` only — sub-numbered teaser chapters
 * (`number.nanos > 0`) aren't surfaced because we'd have no way to
 * construct their slug. Any synthesized chapter that 404s upstream becomes
 * an `error` row via `fetchChapterContent`'s normal failure path.
 */
function synthesizeChapterRefs(
	novelSlug: string,
	prefix: string,
	groups: WwChapterGroup[],
	bounds: { min: number; max: number },
	endpoints: { firstSlug?: string | null; lastSlug?: string | null },
): ChapterRef[] {
	const refs: ChapterRef[] = [];
	let index = 0;
	for (const g of groups) {
		const rawFrom = g.fromChapterNumber?.units ?? null;
		const rawTo = g.toChapterNumber?.units ?? null;
		if (rawFrom == null || rawTo == null || rawTo < rawFrom) continue;
		const from = Math.max(rawFrom, bounds.min);
		const to = Math.min(rawTo, bounds.max);
		if (to < from) continue;
		for (let n = from; n <= to; n++) {
			let slug = `${prefix}${n}`;
			if (n === bounds.min && endpoints.firstSlug) slug = endpoints.firstSlug;
			else if (n === bounds.max && endpoints.lastSlug) slug = endpoints.lastSlug;
			refs.push({
				index,
				title: `Chapter ${n}`,
				sourceUrl: `${ORIGIN}/novel/${novelSlug}/${slug}`,
			});
			index++;
		}
	}
	return refs;
}

/**
 * The chapters an import creates, and so the one chapter count every screen shows: WW's own
 * `chapterCount` also counts sub-numbered teasers the import cannot reach.
 *
 * Null when there are no groups, no derivable slug pattern or no published bounds. Bounds are
 * required because some novels use sentinel group ranges (`from: 0, to: 9999`) that would
 * otherwise generate thousands of ghost chapters (see `synthesizeChapterRefs`).
 */
function publishedChapterRefs(
	novelSlug: string,
	info: WwNovelItem["chapterInfo"],
): ChapterRef[] | null {
	const groups = info?.chapterGroups ?? [];
	const prefix = deriveChapterSlugPrefix(info?.firstChapter?.slug);
	const min = info?.firstChapter?.number?.units;
	const max = info?.latestChapter?.number?.units;
	if (groups.length === 0 || !prefix || typeof min !== "number" || typeof max !== "number") {
		return null;
	}
	return synthesizeChapterRefs(
		novelSlug,
		prefix,
		groups,
		{ min, max },
		{ firstSlug: info?.firstChapter?.slug ?? null, lastSlug: info?.latestChapter?.slug ?? null },
	);
}

function publishedChapterCount(novelSlug: string, info: WwNovelItem["chapterInfo"]): number | null {
	const refs = publishedChapterRefs(novelSlug, info);
	if (refs) return refs.length;
	const listed = info?.chapterCount?.value;
	return typeof listed === "number" ? listed : null;
}

export const wuxiaworldScraper: SerialScraper = {
	id: PROVIDER_ID,

	canHandle(url: string): boolean {
		try {
			const u = new URL(url);
			const hostMatches = u.hostname === HOST || u.hostname === HOST_BARE;
			return hostMatches && NOVEL_PATH_RE.test(u.pathname);
		} catch {
			return false;
		}
	},

	async fetchSeriesMetadata(url: string): Promise<SeriesMetadata> {
		const slug = novelSlugFromUrl(url);
		// User-facing landing page (the "View on Wuxiaworld" button on series
		// detail opens this). The `/chapters` subpage is SSR-rendered and embeds
		// our scraping payload, but WW's SPA client-side-404s on it for some
		// novels — so the user-visible link points at the novel root, while the
		// internal `tocUrl` keeps using `/chapters` where the React Query state
		// (and full chapter group data) lives.
		const sourceUrl = `${ORIGIN}/novel/${slug}`;
		const tocUrl = PATHS.novelChapters(slug);

		await throttle(PROVIDER_ID, THROTTLE_MS);
		const item = findQueryItem<WwNovelItem>(parseHtml(await fetchHtml(tocUrl)), "novel");

		return {
			title: item?.name?.trim() || "Untitled",
			author: item?.authorName?.value?.trim() || null,
			coverImage: item?.coverUrl?.value ?? null,
			// `synopsis.value` is HTML in the JSON blob (`<p>…</p>`) — strip to
			// plain text so the preview UI doesn't render raw markup.
			description: stripTags(item?.synopsis?.value),
			chapterCount: publishedChapterCount(slug, item?.chapterInfo),
			sourceUrl,
			tocUrl,
			provider: PROVIDER_ID,
		};
	},

	async fetchChapterList(tocUrl: string): Promise<ChapterRef[]> {
		const slug = novelSlugFromUrl(tocUrl);

		// Same `/novel/{slug}/chapters` URL the metadata call hit a moment ago.
		// We re-fetch instead of caching across adapter methods because the
		// `SerialScraper` contract treats each method as independent — a cache
		// would have to live in the pipeline, not the adapter. The 2 s
		// per-provider throttle paces both calls; revisit if/when import
		// latency becomes a real problem.
		await throttle(PROVIDER_ID, THROTTLE_MS);
		const item = findQueryItem<WwNovelItem>(
			parseHtml(await fetchHtml(PATHS.novelChapters(slug))),
			"novel",
		);

		return (
			publishedChapterRefs(slug, item?.chapterInfo) ?? [
				{ index: 0, title: "Chapter 1", sourceUrl: tocUrl },
			]
		);
	},

	async fetchChapterContent(ref: ChapterRef): Promise<ChapterFetchResult> {
		try {
			await throttle(PROVIDER_ID, THROTTLE_MS);
			const doc = parseHtml(await fetchHtml(ref.sourceUrl));

			const item = findQueryItem<WwChapterItem>(doc, "chapter");

			// Karma-paywall check: WW serves a partial teaser even for paid
			// chapters, so trust the explicit flag rather than content length.
			if (item?.karmaInfo?.isKarmaRequired === true) {
				return { status: "locked" };
			}

			// Primary path: extract content HTML from the JSON blob and run it
			// through the same paragraph normalizer the other adapters use.
			// Fallback: read `div.chapter-content` directly if the JSON shape
			// drifts but the SSR DOM is still intact.
			const contentHtml = item?.content?.value ?? null;
			const root = contentHtml
				? parseHtml(contentHtml).body
				: doc.querySelector(SELECTORS.chapterContent);
			if (!root) return { status: "error", reason: "CONTENT_NOT_FOUND" };

			stripHidden(root);
			const content = extractParagraphs(root);
			if (!content.trim()) return { status: "error", reason: "EMPTY_CONTENT" };
			return { status: "fetched", content, html: root.innerHTML };
		} catch (err) {
			return { status: "error", reason: err instanceof Error ? err.message : String(err) };
		}
	},

	async search(query: string): Promise<SearchResult[]> {
		// Empty-query guarding belongs to the public surface (registry.searchAll
		// + useSearchSerials' `enabled` flag); keep this a pure extractor.
		await throttle(PROVIDER_ID, THROTTLE_MS);
		return parseNovelsApi(await fetchHtml(PATHS.search(query)));
	},

	async getPopular(): Promise<SearchResult[]> {
		await throttle(PROVIDER_ID, THROTTLE_MS);
		const doc = parseHtml(await fetchHtml(PATHS.novelsListing()));
		const items = findQueryItems<WwNovelItem>(doc, "novels");
		// Sort by trendingScore descending — WW SSRs the page sorted by name,
		// so we re-rank locally to surface what's actually trending.
		const ranked = [...items].sort((a, b) => (b.trendingScore ?? 0) - (a.trendingScore ?? 0));
		const results: SearchResult[] = [];
		for (const item of ranked) {
			if (!item.name || !item.slug) continue;
			results.push({
				title: item.name,
				author: item.authorName?.value?.trim() || null,
				description: stripTags(item.synopsis?.value),
				coverImage: item.coverUrl?.value ?? null,
				chapterCount: publishedChapterCount(item.slug, item.chapterInfo),
				sourceUrl: `${ORIGIN}/novel/${item.slug}`,
				provider: PROVIDER_ID,
			});
		}
		return results;
	},
};

/**
 * Parse a Wuxiaworld novels-API JSON response. The same `{ items: [...] }`
 * shape is returned by both the `/search` and the empty-query "popular"
 * endpoints. Any JSON.parse failure propagates intentionally so the registry
 * fan-out catches it and reports the provider as unavailable.
 */
function parseNovelsApi(raw: string): SearchResult[] {
	const parsed = JSON.parse(raw) as { items?: WwSearchItem[] };
	const items = parsed?.items ?? [];
	const results: SearchResult[] = [];
	for (const item of items) {
		if (!item.name || !item.slug) continue;
		results.push({
			title: item.name,
			// WW search results don't include a separate author/translator
			// field; fetchSeriesMetadata returns the full author from the
			// novel page.
			author: null,
			// JSON `synopsis` embeds HTML (`<p>`, `<br>`, entities). Strip
			// to plain text so the preview UI doesn't render raw markup.
			description: stripTags(item.synopsis),
			coverImage: item.coverUrl ?? null,
			chapterCount: typeof item.chapterCount === "number" ? item.chapterCount : null,
			sourceUrl: `${ORIGIN}/novel/${item.slug}`,
			provider: PROVIDER_ID,
		});
	}
	return results;
}
