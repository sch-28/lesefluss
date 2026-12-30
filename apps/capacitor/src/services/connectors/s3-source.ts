import {
	canonicalQuery,
	EMPTY_PAYLOAD_SHA256,
	isS3PathStyle,
	normalizePrefix,
	plainHttpHostOf,
	signV4,
	uriEncode,
} from "@lesefluss/core/connectors";
import {
	connectorDownload,
	connectorHashFile,
	connectorReadBytes,
	connectorRequest,
	hashesNatively,
} from "./connector-http";
import { isBookFileName, platformReason } from "./formats";
import {
	childrenNamed,
	childText,
	type FolderStats,
	MAX_ENTRIES_PER_PAGE,
	naturalOrder,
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
import type { S3Config } from "./types";

function bucketBase(config: S3Config): string {
	const endpoint = new URL(config.endpoint.trim());
	return isS3PathStyle(config)
		? `${endpoint.protocol}//${endpoint.host}/${config.bucket}`
		: `${endpoint.protocol}//${config.bucket}.${endpoint.host}`;
}

/**
 * One folder level under `prefix`: sub-folders as CommonPrefixes, files as
 * Contents. `recursive` lists every key below it instead, folders flattened.
 */
export function listFolderUrl(
	config: S3Config,
	prefix: string,
	token: string | null,
	{ recursive = false }: { recursive?: boolean } = {},
): string {
	const query = canonicalQuery({
		"list-type": "2",
		...(recursive ? {} : { delimiter: "/" }),
		"max-keys": String(MAX_ENTRIES_PER_PAGE),
		...(prefix ? { prefix } : {}),
		...(token ? { "continuation-token": token } : {}),
	});
	return isS3PathStyle(config)
		? `${bucketBase(config)}?${query}`
		: `${bucketBase(config)}/?${query}`;
}

export function objectUrl(config: S3Config, key: string): string {
	return `${bucketBase(config)}/${key.split("/").map(uriEncode).join("/")}`;
}

export type S3Listing = {
	folders: string[];
	files: { key: string; size: number }[];
	next: string | null;
};

/** The kept path of a bucket's own top: a key prefix never starts with "/", and an empty path would read as none. */
const BUCKET_ROOT_PATH = "/";

/** A URL resolves "." and ".." segments, so such a key would reach an object outside the folder. */
function hasDotSegment(key: string): boolean {
	return key.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * A ListObjectsV2 answer, keeping only what lies directly under `prefix`: a
 * server that names other keys gets them ignored, not shown.
 */
export function parseListObjects(body: string, truncated: boolean, prefix: string): S3Listing {
	const root = parseUntrustedXml(body, truncated, "ListBucketResult").documentElement;
	const folders = childrenNamed(root, "CommonPrefixes")
		.map((node) => childText(node, "Prefix") ?? "")
		.filter((p) => p.startsWith(prefix) && p.length > prefix.length && p.endsWith("/"))
		.filter((p) => !p.slice(prefix.length, -1).includes("/"))
		.filter((p) => !hasDotSegment(p));
	const files = childrenNamed(root, "Contents")
		.map((node) => ({ key: childText(node, "Key") ?? "", size: Number(childText(node, "Size")) }))
		.filter(({ key }) => key.startsWith(prefix) && key.length > prefix.length)
		.filter(({ key }) => !key.slice(prefix.length).includes("/"))
		.filter(({ key }) => !hasDotSegment(key))
		.map(({ key, size }) => ({ key, size: Number.isFinite(size) && size >= 0 ? size : 0 }));
	const more = childText(root, "IsTruncated") === "true";
	const next = more ? childText(root, "NextContinuationToken") : null;
	return {
		folders: folders.slice(0, MAX_ENTRIES_PER_PAGE),
		files: files.slice(0, MAX_ENTRIES_PER_PAGE),
		next: next || null,
	};
}

/** Every key below `prefix`, at any depth, of one page of a listing without delimiter. */
export function parseKeysBelow(
	body: string,
	truncated: boolean,
	prefix: string,
): { files: { key: string; size: number }[]; next: string | null } {
	const root = parseUntrustedXml(body, truncated, "ListBucketResult").documentElement;
	const files = childrenNamed(root, "Contents")
		.map((node) => ({ key: childText(node, "Key") ?? "", size: Number(childText(node, "Size")) }))
		.filter(({ key }) => key.startsWith(prefix) && key.length > prefix.length && !key.endsWith("/"))
		.filter(({ key }) => !hasDotSegment(key))
		.slice(0, MAX_ENTRIES_PER_PAGE)
		.map(({ key, size }) => ({ key, size: Number.isFinite(size) && size >= 0 ? size : 0 }));
	const more = childText(root, "IsTruncated") === "true";
	return { files, next: (more && childText(root, "NextContinuationToken")) || null };
}

/** Pages of a folder's recursive listing read for its size and count; past them it says "more than". */
export const FOLDER_STATS_MAX_PAGES = 10;

/** An S3 error answer as the reason a reader sees. */
export function s3ErrorCode(status: number, body: string): SourceErrorCode {
	const code = /<Code>([^<]{1,64})<\/Code>/.exec(body)?.[1];
	switch (code) {
		case "InvalidAccessKeyId":
		case "SignatureDoesNotMatch":
		case "RequestTimeTooSkewed":
			return "SOURCE_LOGIN_REJECTED";
		case "AccessDenied":
			return "SOURCE_NO_PERMISSION";
		case "NoSuchBucket":
		case "NoSuchKey":
			return "SOURCE_NOT_FOUND";
	}
	if (status === 401) return "SOURCE_LOGIN_REJECTED";
	if (status === 403) return "SOURCE_NO_PERMISSION";
	if (status === 404) return "SOURCE_NOT_FOUND";
	return status >= 500 ? "SOURCE_UNREACHABLE" : "SOURCE_BAD_ANSWER";
}

const nameOf = (key: string) => key.replace(/\/$/, "").split("/").pop() ?? key;

function toPage(listing: S3Listing, prefix: string): StoragePage {
	const folders: StorageEntry[] = listing.folders
		.sort(naturalOrder)
		.map((p) => ({ kind: "folder", key: p, name: nameOf(p), location: p }));
	const files: StorageFile[] = listing.files
		.filter(({ key }) => isBookFileName(key))
		.sort((a, b) => naturalOrder(a.key, b.key))
		.map(({ key, size }) => ({
			kind: "file",
			key,
			name: nameOf(key),
			size,
			sourcePath: key,
			href: key,
			unavailable: platformReason(key),
		}));
	return {
		title: prefix ? nameOf(prefix) : "",
		entries: [...folders, ...files],
		cursor: listing.next,
	};
}

export function s3Source(
	connectorId: string,
	config: S3Config,
	now = () => new Date(),
): StorageSource {
	const root = normalizePrefix(config.prefix);
	const plainHttpHost = plainHttpHostOf(config);
	const connection = { id: connectorId };
	// A config without keys is one the desktop shell holds the keys of, and signs for.
	const sign = async (method: "GET" | "HEAD", url: string) =>
		!config.secretAccessKey
			? { "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 }
			: signV4(
					method,
					url,
					{ "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
					{
						accessKeyId: config.accessKeyId.trim(),
						secretAccessKey: config.secretAccessKey,
						region: config.region,
						service: "s3",
					},
					now(),
				);
	// The connection's folder is as far up as browsing goes.
	const assertInside = (key: string) => {
		if (!key.startsWith(root) || hasDotSegment(key)) throw sourceError("SOURCE_REFUSED");
	};

	const getListing = async (url: string) => {
		let res: Awaited<ReturnType<typeof connectorRequest>>;
		try {
			res = await connectorRequest({
				url,
				method: "GET",
				headers: await sign("GET", url),
				plainHttpHost,
				connection,
			});
		} catch (err) {
			throw sourceErrorOf(err);
		}
		if (res.status !== 200) throw sourceError(s3ErrorCode(res.status, res.body));
		return res;
	};

	return {
		connectorId,
		kind: "s3",
		root,
		sortsByName: true,
		async list(location, cursor) {
			assertInside(location);
			const res = await getListing(listFolderUrl(config, location, cursor ?? null));
			return toPage(parseListObjects(res.body, res.truncated, location), location);
		},
		async folderStats(location, signal) {
			assertInside(location);
			const stats: FolderStats = { bytes: 0, books: 0, more: false };
			let token: string | null = null;
			for (let page = 0; page < FOLDER_STATS_MAX_PAGES; page++) {
				if (signal?.aborted) throw new Error("CANCELLED");
				const res = await getListing(listFolderUrl(config, location, token, { recursive: true }));
				const listed = parseKeysBelow(res.body, res.truncated, location);
				for (const { key, size } of listed.files) {
					stats.bytes += size;
					if (isBookFileName(key) && !platformReason(key)) stats.books += 1;
				}
				token = listed.next;
				if (!token) return stats;
			}
			return { ...stats, more: true };
		},
		async searchLocation() {
			return null;
		},
		async sizeOf(file) {
			assertInside(file.href);
			const url = objectUrl(config, file.href);
			try {
				const res = await connectorRequest({
					url,
					method: "HEAD",
					headers: await sign("HEAD", url),
					plainHttpHost,
					connection,
				});
				if (res.status !== 200) throw sourceError(s3ErrorCode(res.status, ""));
				const length = Number(res.headers.contentLength);
				return res.headers.contentLength !== null && Number.isFinite(length) ? length : null;
			} catch (err) {
				throw sourceErrorOf(err);
			}
		},
		async download(file, { maxBytes, signal, onBytes }) {
			assertInside(file.href);
			const url = objectUrl(config, file.href);
			let answer: Awaited<ReturnType<typeof connectorDownload>>;
			try {
				answer = await connectorDownload({
					url,
					headers: await sign("GET", url),
					plainHttpHost,
					connection,
					maxBytes,
					signal,
					onBytes,
				});
			} catch (err) {
				throw sourceErrorOf(err);
			}
			if (!answer.ok) throw sourceError(s3ErrorCode(answer.status, answer.body));
			return answer.file;
		},
		folderPath(location) {
			if (location === root) return root || BUCKET_ROOT_PATH;
			if (!location.startsWith(root) || hasDotSegment(location)) return null;
			return syncablePath(location);
		},
		folderAt(path) {
			if (path === BUCKET_ROOT_PATH) return root === "" ? "" : null;
			return path.startsWith(root) && !hasDotSegment(path) ? path : null;
		},
		fileAt(sourcePath, name) {
			if (!sourcePath.startsWith(root) || hasDotSegment(sourcePath)) return null;
			return { kind: "file", key: sourcePath, name, size: null, sourcePath, href: sourcePath };
		},
		async readBytes(href, { range, maxBytes, signal }) {
			assertInside(href);
			const url = objectUrl(config, href);
			let answer: Awaited<ReturnType<typeof connectorReadBytes>>;
			try {
				answer = await connectorReadBytes({
					url,
					headers: await sign("GET", url),
					plainHttpHost,
					connection,
					range,
					maxBytes,
					signal,
				});
			} catch (err) {
				throw sourceErrorOf(err);
			}
			if (answer.status !== 200 && answer.status !== 206)
				throw sourceError(s3ErrorCode(answer.status, answer.body));
			return answer;
		},
		...(hashesNatively && {
			async hashFile(href, { total, signal, onBytes }) {
				assertInside(href);
				const url = objectUrl(config, href);
				let answer: Awaited<ReturnType<typeof connectorHashFile>>;
				try {
					answer = await connectorHashFile({
						url,
						headers: await sign("GET", url),
						plainHttpHost,
						connection,
						total,
						signal,
						onBytes,
					});
				} catch (err) {
					throw sourceErrorOf(err);
				}
				if (answer.status !== 200 && answer.status !== 206)
					throw sourceError(s3ErrorCode(answer.status, answer.body));
				return answer;
			},
		}),
	};
}
