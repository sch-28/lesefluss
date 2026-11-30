import { MIN_SECRET_LENGTH } from "../../utils/redact";
import { plainHttpHostOf } from "./address";
import { connectorDownload, connectorReadBytes, connectorRequest } from "./connector-http";
import { CBR_ANDROID_ONLY, canConvertCbr, extensionForMime } from "./formats";
import { basicAuth } from "./opds";
import { secretsOf } from "./secrets";
import {
	childrenNamed,
	childText,
	MAX_ENTRIES_PER_PAGE,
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
const PREFERRED_EXTENSIONS = ["epub", "pdf", "cbz", "cbr", "md", "txt", "html"];
const ATOM_ACCEPT = "application/atom+xml, application/xml;q=0.9";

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
 * `opdsHrefOf` turns it back into the file's address.
 */
export function opdsSourcePath(entryId: string, fileUrl: string, config: OpdsConfig): string {
	const catalog = catalogBase(config);
	const url = new URL(fileUrl);
	let path = fileUrl.startsWith(`${catalog}/`)
		? fileUrl.slice(catalog.length + 1)
		: url.pathname + url.search;
	if (holdsSecret(path, config)) path = "";
	// Encoded so an id that is itself a URL still makes a path sync takes.
	const full = `${path}#${encodeURIComponent(entryId)}`;
	return holdsSecret(full, config) ? "" : full;
}

/** The file's address again, or null when its path had to be left out. */
export function opdsHrefOf(sourcePath: string, config: OpdsConfig): string | null {
	const hash = sourcePath.indexOf("#");
	const path = hash < 0 ? sourcePath : sourcePath.slice(0, hash);
	if (!path) return null;
	const catalog = catalogBase(config);
	return resolveInCatalog(
		path.startsWith("/") ? path : `${catalog}/${path}`,
		catalog,
		config.catalogUrl,
	);
}

const catalogBase = (config: OpdsConfig) => config.catalogUrl.trim().replace(/\/+$/, "");

type Link = {
	rel: string;
	type: string;
	href: string | null;
	length: number | null;
	title: string | null;
};

function linksOf(node: Element): Link[] {
	return childrenNamed(node, "link").map((link) => {
		const length = Number(link.getAttribute("length"));
		return {
			rel: link.getAttribute("rel") ?? "",
			type: (link.getAttribute("type") ?? "").toLowerCase(),
			href: link.getAttribute("href"),
			length: link.hasAttribute("length") && Number.isFinite(length) && length >= 0 ? length : null,
			title: link.getAttribute("title"),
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
			entries.push(fileEntry(id, title, acquisitions, resolve, config));
			continue;
		}
		const sub = links.find((l) => isAtom(l.type) && !NOT_SUBSECTION.has(l.rel));
		const location = resolve(sub?.href ?? null);
		if (location) entries.push({ kind: "folder", key: id, name: title, location });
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
		sourcePath: opdsSourcePath(id, href, config),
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
		async sizeOf(file: StorageFile) {
			try {
				const res = await connectorRequest({
					url: inCatalog(file.href),
					method: "HEAD",
					headers,
					plainHttpHost,
				});
				if (res.status !== 200) return null;
				const length = Number(res.headers.contentLength);
				return res.headers.contentLength !== null && Number.isFinite(length) ? length : null;
			} catch {
				return null;
			}
		},
		async download(file, { maxBytes, signal, onBytes }) {
			let answer: Awaited<ReturnType<typeof connectorDownload>>;
			try {
				answer = await connectorDownload({
					url: inCatalog(file.href),
					headers,
					plainHttpHost,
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
		async readBytes(href, { range, maxBytes, signal }) {
			let answer: Awaited<ReturnType<typeof connectorReadBytes>>;
			try {
				answer = await connectorReadBytes({
					url: inCatalog(href),
					headers,
					plainHttpHost,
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
	};
}
