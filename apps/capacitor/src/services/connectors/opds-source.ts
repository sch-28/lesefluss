import { pageImageOf } from "@lesefluss/book-import/comic/page-image";
import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { basicAuth, plainHttpHostOf } from "@lesefluss/core/connectors";
import { MIN_SECRET_LENGTH } from "../../utils/redact";
import {
	connectorDownload,
	connectorHashFile,
	connectorReadBytes,
	connectorRequest,
	hashesNatively,
} from "./connector-http";
import { CBR_ANDROID_ONLY, canConvertCbr, extensionForMime } from "./formats";
import { secretsOf } from "./secrets";
import {
	childrenNamed,
	childText,
	MAX_ENTRIES_PER_PAGE,
	type PageStream,
	parseUntrustedXml,
	type SourceErrorCode,
	type StorageEntry,
	type StorageFile,
	type StoragePage,
	type StorageSource,
	sourceError,
	sourceErrorOf,
	syncablePath,
} from "./storage-source";
import type { OpdsConfig } from "./types";

const ACQUISITION = "http://opds-spec.org/acquisition";
const OPEN_ACCESS = `${ACQUISITION}/open-access`;
/** Links that are not a way into a sub-feed, even when they point at one. */
const NOT_SUBSECTION = new Set([
	"self",
	"start",
	"up",
	"alternate",
	"search",
	"next",
	"previous",
	"first",
	"last",
]);
/** Earlier wins when an entry offers several. */
const PREFERRED_EXTENSIONS = [
	"epub",
	"pdf",
	"fb2",
	"fbz",
	"docx",
	"azw3",
	"mobi",
	"azw",
	"prc",
	"cbz",
	"cbr",
	"md",
	"txt",
	"html",
];
const ATOM_ACCEPT = "application/atom+xml, application/xml;q=0.9";
const PSE_NS = "http://vaemendis.net/opds-pse/ns";
/** Atom threading: a navigation link's `thr:count` is how many entries its feed holds. */
const THREAD_NS = "http://purl.org/syndication/thread/1.0";
const PSE_STREAM = "http://vaemendis.net/opds-pse/stream";
/** The page width asked of a catalog that scales pages: a large screen's, never the original's. */
const PSE_MAX_WIDTH = 2560;
const PAGE_NUMBER = "{pageNumber}";
const MAX_WIDTH = "{maxWidth}";

/**
 * Feeds, search and files are read only from the catalog's own origin: the
 * login goes with every request, and a feed is the server's word, not the
 * user's. A link elsewhere is dropped, or for a file, shown as not importable.
 * Only http(s); never a private scheme.
 */
export function resolveInCatalog(
	href: string | null,
	base: string,
	catalogUrl: string,
): string | null {
	if (!href) return null;
	let url: URL;
	try {
		url = new URL(href, base);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	if (url.username || url.password) return null;
	if (url.origin !== new URL(catalogUrl).origin) return null;
	url.hash = "";
	return url.href;
}

function holdsSecret(text: string, config: OpdsConfig): boolean {
	let decoded = text;
	try {
		decoded = decodeURIComponent(text);
	} catch {}
	return secretsOf(config).some(
		// A short password would match ordinary path text; it travels in a header, never a URL.
		(secret) =>
			secret.length >= MIN_SECRET_LENGTH && (text.includes(secret) || decoded.includes(secret)),
	);
}

/**
 * The file's place in the catalog without anything that unlocks it, then `#`
 * and the entry id. Under the catalog address it is relative to that address,
 * so a Kavita API key in it stays out; elsewhere it starts with `/` from the
 * server's root. Empty before the `#` when a secret would still be in it.
 * `opdsHrefOf` turns it back into the file's address. A page stream that
 * holds no secret follows as `#pse=<count>.<encoded template>`, which
 * `pseOfSourcePath` reads back and `sourceIdentityOf` leaves out.
 */
export function opdsSourcePath(
	entryId: string,
	fileUrl: string,
	config: OpdsConfig,
	pse: PseLink | null = null,
): string {
	let path = catalogPathOf(fileUrl, config);
	if (holdsSecret(path, config)) path = "";
	// Encoded so an id that is itself a URL still makes a path sync takes.
	const full = `${path}#${encodeURIComponent(entryId)}`;
	if (holdsSecret(full, config)) return "";
	const withPse = pse ? `${full}#pse=${pse.count}.${encodeURIComponent(pse.template)}` : full;
	return pse && !holdsSecret(withPse, config) && syncablePath(withPse) ? withPse : full;
}

function catalogPathOf(url: string, config: OpdsConfig): string {
	const catalog = catalogBase(config);
	const parsed = new URL(url);
	return url.startsWith(`${catalog}/`)
		? url.slice(catalog.length + 1)
		: parsed.pathname + parsed.search;
}

/** A path `catalogPathOf` made, as an address in the catalog again. */
function catalogUrlOf(path: string, config: OpdsConfig): string | null {
	const catalog = catalogBase(config);
	return resolveInCatalog(
		path.startsWith("/") ? path : `${catalog}/${path}`,
		catalog,
		config.catalogUrl,
	);
}

/** The file's address again, or null when its path had to be left out. */
export function opdsHrefOf(sourcePath: string, config: OpdsConfig): string | null {
	const hash = sourcePath.indexOf("#");
	const path = hash < 0 ? sourcePath : sourcePath.slice(0, hash);
	return path ? catalogUrlOf(path, config) : null;
}

/** A comic's OPDS-PSE page stream: its page count and its page address template, as a catalog path. */
export type PseLink = { count: number; template: string };

const SENTINEL_PAGE = "lfpsepage";
const SENTINEL_WIDTH = "lfpsewidth";

const occurrences = (text: string, part: string) => text.split(part).length - 1;

/**
 * The page template's own checks: `{pageNumber}` once, `{maxWidth}` at most
 * once, no other placeholder. The count and every page are the catalog's
 * word, so a count past what an archive may hold is refused too.
 */
function isPseShape(count: number, template: string): boolean {
	return (
		Number.isInteger(count) &&
		count >= 1 &&
		count <= ZIP_LIMITS.entries &&
		occurrences(template, PAGE_NUMBER) === 1 &&
		occurrences(template, MAX_WIDTH) <= 1 &&
		!/[{}]/.test(template.replace(PAGE_NUMBER, "").replace(MAX_WIDTH, ""))
	);
}

/** The entry's PSE link as a catalog path, or null when it has none fit to follow. */
export function pseLinkOf(
	entry: Element,
	resolve: (href: string | null) => string | null,
	config: OpdsConfig,
): PseLink | null {
	const link = childrenNamed(entry, "link").find((node) => node.getAttribute("rel") === PSE_STREAM);
	const href = link?.getAttribute("href");
	// Every catalog seen names the namespace `pse`; a parser without namespaces sees only that name.
	const count = Number(
		link?.getAttributeNS(PSE_NS, "count") ?? link?.getAttribute("pse:count") ?? Number.NaN,
	);
	if (!href || !isPseShape(count, href)) return null;
	if (href.includes(SENTINEL_PAGE) || href.includes(SENTINEL_WIDTH)) return null;
	// URL resolution would percent-encode the braces, so they wait as plain words.
	const resolved = resolve(
		href.replace(PAGE_NUMBER, SENTINEL_PAGE).replace(MAX_WIDTH, SENTINEL_WIDTH),
	);
	if (!resolved || occurrences(resolved, SENTINEL_PAGE) !== 1) return null;
	const template = catalogPathOf(resolved, config)
		.replace(SENTINEL_PAGE, PAGE_NUMBER)
		.replace(SENTINEL_WIDTH, MAX_WIDTH);
	return isPseShape(count, template) && !holdsSecret(template, config) ? { count, template } : null;
}

/** The PSE link a `sourcePath` carries, checked again: it came through sync. */
export function pseOfSourcePath(sourcePath: string): PseLink | null {
	const match = /#pse=(\d{1,5})\.([^#]+)$/.exec(sourcePath);
	if (!match) return null;
	let template: string;
	try {
		template = decodeURIComponent(match[2]);
	} catch {
		return null;
	}
	const count = Number(match[1]);
	return isPseShape(count, template) ? { count, template } : null;
}

const catalogBase = (config: OpdsConfig) => config.catalogUrl.trim().replace(/\/+$/, "");

type Link = {
	rel: string;
	type: string;
	href: string | null;
	length: number | null;
	title: string | null;
	count: number | null;
};

function countOf(link: Element): number | null {
	const raw = link.getAttributeNS(THREAD_NS, "count") ?? link.getAttribute("thr:count");
	const count = raw === null ? Number.NaN : Number(raw);
	return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function linksOf(node: Element): Link[] {
	return childrenNamed(node, "link").map((link) => {
		const length = Number(link.getAttribute("length"));
		return {
			rel: link.getAttribute("rel") ?? "",
			type: (link.getAttribute("type") ?? "").toLowerCase(),
			href: link.getAttribute("href"),
			length: link.hasAttribute("length") && Number.isFinite(length) && length >= 0 ? length : null,
			title: link.getAttribute("title"),
			count: countOf(link),
		};
	});
}

const isAtom = (type: string) => type.startsWith("application/atom+xml");
const clean = (text: string | null | undefined, max = 300) =>
	(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const safeName = (title: string) =>
	title
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it strips
		.replace(/[/\\:*?"<>|\u0000-\u001f]/g, " ")
		.replace(/\s+/g, " ")
		.trim() || "Book";

export type OpdsFeed = {
	title: string;
	entries: StorageEntry[];
	next: string | null;
	search: Link | null;
};

export function parseOpdsFeed(
	body: string,
	truncated: boolean,
	feedUrl: string,
	config: OpdsConfig,
): OpdsFeed {
	const feed = parseUntrustedXml(body, truncated, "feed").documentElement;
	const resolve = (href: string | null) => resolveInCatalog(href, feedUrl, config.catalogUrl);
	const feedLinks = linksOf(feed);
	const entries: StorageEntry[] = [];
	for (const [index, entry] of childrenNamed(feed, "entry")
		.slice(0, MAX_ENTRIES_PER_PAGE)
		.entries()) {
		const title = clean(childText(entry, "title")) || "Untitled";
		const id = clean(childText(entry, "id"), 512) || `${feedUrl}#${index}`;
		const links = linksOf(entry);
		const acquisitions = links.filter((l) => l.rel === ACQUISITION || l.rel === OPEN_ACCESS);
		if (acquisitions.length > 0) {
			entries.push(
				fileEntry(id, title, acquisitions, resolve, config, pseLinkOf(entry, resolve, config)),
			);
			continue;
		}
		const sub = links.find((l) => isAtom(l.type) && !NOT_SUBSECTION.has(l.rel));
		const location = resolve(sub?.href ?? null);
		if (!location) continue;
		const count = sub?.count ?? null;
		entries.push({
			kind: "folder",
			key: id,
			name: title,
			location,
			...(count !== null ? { count } : {}),
		});
	}
	return {
		title: clean(childText(feed, "title")),
		entries,
		next: resolve(feedLinks.find((l) => l.rel === "next" && isAtom(l.type))?.href ?? null),
		search: feedLinks.find((l) => l.rel === "search") ?? null,
	};
}

function fileEntry(
	id: string,
	title: string,
	acquisitions: Link[],
	resolve: (href: string | null) => string | null,
	config: OpdsConfig,
	pse: PseLink | null,
): StorageFile {
	const offered = acquisitions
		.map((link) => ({ link, ext: extensionForMime(link.type) }))
		.filter((o): o is { link: Link; ext: string } => o.ext !== null)
		.filter((o) => o.ext !== "cbr" || canConvertCbr())
		.sort((a, b) => PREFERRED_EXTENSIONS.indexOf(a.ext) - PREFERRED_EXTENSIONS.indexOf(b.ext));
	const base = { kind: "file" as const, key: id, size: null, sourcePath: "", href: "" };
	if (offered.length === 0) {
		const formats = [...new Set(acquisitions.map((l) => formatLabel(l.type)))].join(", ");
		const cbrOnly = acquisitions.some((l) => extensionForMime(l.type) === "cbr");
		return {
			...base,
			name: title,
			unavailable: cbrOnly
				? CBR_ANDROID_ONLY
				: `No format this app reads (${formats || "unknown"})`,
		};
	}
	const [{ link, ext }] = offered;
	const name = `${safeName(title)}.${ext}`;
	const href = resolve(link.href);
	if (!href) return { ...base, name, unavailable: "The file is served from another address" };
	return {
		...base,
		name,
		size: link.length,
		mimeType: link.type.split(";")[0],
		href,
		sourcePath: opdsSourcePath(id, href, config, pse),
	};
}

function formatLabel(type: string): string {
	const sub = type.split(";")[0]?.split("/")[1] ?? "";
	return sub
		.replace(/^(x-|vnd\.)/, "")
		.replace(/\+.*$/, "")
		.toUpperCase()
		.slice(0, 20);
}

/** An OpenSearch description's Atom template, or null. */
export function parseOpenSearch(body: string, truncated: boolean): string | null {
	const root = parseUntrustedXml(body, truncated, "OpenSearchDescription").documentElement;
	const url = childrenNamed(root, "Url").find((u) =>
		isAtom((u.getAttribute("type") ?? "").toLowerCase()),
	);
	const template = url?.getAttribute("template") ?? null;
	return template?.includes("{searchTerms}") ? template : null;
}

export function opdsErrorCode(status: number, hasLogin: boolean): SourceErrorCode {
	if (status === 401) return hasLogin ? "SOURCE_LOGIN_REJECTED" : "SOURCE_LOGIN_NEEDED";
	if (status === 403) return "SOURCE_NO_PERMISSION";
	if (status === 404 || status === 410) return "SOURCE_NOT_FOUND";
	return status >= 500 ? "SOURCE_UNREACHABLE" : "SOURCE_BAD_ANSWER";
}

export function opdsSource(connectorId: string, config: OpdsConfig): StorageSource {
	const catalogUrl = new URL(config.catalogUrl.trim()).href;
	const plainHttpHost = plainHttpHostOf(config);
	const connection = { id: connectorId };
	const headers: Record<string, string> = config.username
		? { authorization: basicAuth(config.username, config.password) }
		: {};
	const inCatalog = (url: string) => {
		const resolved = resolveInCatalog(url, catalogUrl, catalogUrl);
		if (!resolved) throw sourceError("SOURCE_REFUSED");
		return resolved;
	};
	const fail = (status: number) => sourceError(opdsErrorCode(status, !!config.username));

	async function fetchText(url: string): Promise<{ body: string; truncated: boolean }> {
		let res: Awaited<ReturnType<typeof connectorRequest>>;
		try {
			res = await connectorRequest({
				url: inCatalog(url),
				method: "GET",
				headers: { ...headers, accept: ATOM_ACCEPT },
				plainHttpHost,
				connection,
			});
		} catch (err) {
			throw sourceErrorOf(err);
		}
		if (res.status !== 200) throw fail(res.status);
		return res;
	}

	let search: { link: Link; base: string } | null = null;

	async function list(location: string, cursor?: string | null): Promise<StoragePage> {
		const url = cursor ?? location;
		const { body, truncated } = await fetchText(url);
		const feed = parseOpdsFeed(body, truncated, url, config);
		if (feed.search && !search) search = { link: feed.search, base: url };
		return { title: feed.title, entries: feed.entries, cursor: feed.next };
	}

	return {
		connectorId,
		kind: "opds",
		root: catalogUrl,
		sortsByName: false,
		list,
		async searchLocation(query) {
			if (!search) await list(catalogUrl);
			if (!search) return null;
			const { link, base } = search;
			let template: string | null = null;
			if (isAtom(link.type) && link.href?.includes("{searchTerms}")) template = link.href;
			else if (link.type.startsWith("application/opensearchdescription+xml")) {
				const description = resolveInCatalog(link.href, base, catalogUrl);
				if (!description) return null;
				const { body, truncated } = await fetchText(description);
				template = parseOpenSearch(body, truncated);
			}
			if (!template) return null;
			// The braces would be percent-encoded by URL resolution, so fill first.
			const filled = template
				.replace("{searchTerms}", encodeURIComponent(query))
				.replace(/\{[^}]*\?\}/g, "");
			return resolveInCatalog(filled, base, catalogUrl);
		},
		/** Throws only when the catalog says the file is gone; any other failure is an unknown size. */
		async sizeOf(file: StorageFile) {
			const res = await connectorRequest({
				url: inCatalog(file.href),
				method: "HEAD",
				headers,
				plainHttpHost,
				connection,
			}).catch(() => null);
			if (res?.status === 404 || res?.status === 410) throw fail(res.status);
			if (res?.status !== 200) return null;
			const length = Number(res.headers.contentLength);
			return res.headers.contentLength !== null && Number.isFinite(length) ? length : null;
		},
		async download(file, { maxBytes, signal, onBytes }) {
			let answer: Awaited<ReturnType<typeof connectorDownload>>;
			try {
				answer = await connectorDownload({
					url: inCatalog(file.href),
					headers,
					plainHttpHost,
					connection,
					maxBytes,
					signal,
					onBytes,
				});
			} catch (err) {
				throw sourceErrorOf(err);
			}
			if (!answer.ok) throw fail(answer.status);
			return answer.file;
		},
		folderPath(location) {
			const url = resolveInCatalog(location, catalogUrl, catalogUrl);
			if (!url || url === catalogUrl) return null;
			const catalog = catalogBase(config);
			const parsed = new URL(url);
			const path = url.startsWith(`${catalog}/`)
				? url.slice(catalog.length + 1)
				: parsed.pathname + parsed.search;
			return holdsSecret(path, config) ? null : syncablePath(path);
		},
		folderAt(path) {
			return path.includes("#") ? null : opdsHrefOf(path, config);
		},
		fileAt(sourcePath, name) {
			const href = opdsHrefOf(sourcePath, config);
			return href ? { kind: "file", key: sourcePath, name, size: null, sourcePath, href } : null;
		},
		pageStream(sourcePath): PageStream | null {
			const pse = pseOfSourcePath(sourcePath);
			if (!pse) return null;
			return {
				count: pse.count,
				async readPage(index, signal) {
					if (!Number.isInteger(index) || index < 0 || index >= pse.count)
						throw new Error("PAGE_NOT_IN_STREAM");
					const filled = pse.template
						.replace(PAGE_NUMBER, String(index))
						.replace(MAX_WIDTH, String(PSE_MAX_WIDTH));
					const url = catalogUrlOf(filled, config);
					if (!url) throw sourceError("SOURCE_REFUSED");
					let answer: Awaited<ReturnType<typeof connectorReadBytes>>;
					try {
						answer = await connectorReadBytes({
							url: inCatalog(url),
							headers: { ...headers, accept: "image/*" },
							plainHttpHost,
							connection,
							range: null,
							maxBytes: ZIP_LIMITS.entryBytes,
							signal,
						});
					} catch (err) {
						throw sourceErrorOf(err);
					}
					if (answer.status !== 200) throw fail(answer.status);
					if (answer.overflow) throw new Error("COMIC_PAGE_TOO_LARGE");
					if (!pageImageOf(answer.bytes)) throw new Error("COMIC_PAGE_NOT_IMAGE");
					return answer.bytes;
				},
			};
		},
		async readBytes(href, { range, maxBytes, signal }) {
			let answer: Awaited<ReturnType<typeof connectorReadBytes>>;
			try {
				answer = await connectorReadBytes({
					url: inCatalog(href),
					headers,
					plainHttpHost,
					connection,
					range,
					maxBytes,
					signal,
				});
			} catch (err) {
				throw sourceErrorOf(err);
			}
			if (answer.status !== 200 && answer.status !== 206) throw fail(answer.status);
			return answer;
		},
		...(hashesNatively && {
			async hashFile(href, { total, signal, onBytes }) {
				let answer: Awaited<ReturnType<typeof connectorHashFile>>;
				try {
					answer = await connectorHashFile({
						url: inCatalog(href),
						headers,
						plainHttpHost,
						connection,
						total,
						signal,
						onBytes,
					});
				} catch (err) {
					throw sourceErrorOf(err);
				}
				if (answer.status !== 200 && answer.status !== 206) throw fail(answer.status);
				return answer;
			},
		}),
	};
}
