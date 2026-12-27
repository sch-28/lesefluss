import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FOLDER_STATS_MAX_PAGES,
	listFolderUrl,
	objectUrl,
	parseKeysBelow,
	parseListObjects,
	s3ErrorCode,
	s3Source,
} from "../s3-source";
import type { StorageFile } from "../storage-source";
import type { S3Config } from "../types";

const config: S3Config = {
	kind: "s3",
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "marvel/",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

const listing = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${body}</ListBucketResult>`;

const page1 = listing(`
  <Name>comics</Name><Prefix>marvel/</Prefix><KeyCount>5</KeyCount><MaxKeys>1000</MaxKeys>
  <IsTruncated>true</IsTruncated><NextContinuationToken>tok/en+1=</NextContinuationToken>
  <Contents><Key>marvel/Spider-Man 10.cbz</Key><Size>52000000</Size></Contents>
  <Contents><Key>marvel/Spider-Man 2.cbz</Key><Size>51000000</Size></Contents>
  <Contents><Key>marvel/notes.txt.bak</Key><Size>10</Size></Contents>
  <Contents><Key>marvel/</Key><Size>0</Size></Contents>
  <Contents><Key>dc/batman.cbz</Key><Size>1</Size></Contents>
  <Contents><Key>marvel/deep/inside.cbz</Key><Size>1</Size></Contents>
  <Contents><Key>marvel/..</Key><Size>1</Size></Contents>
  <CommonPrefixes><Prefix>marvel/annuals/</Prefix></CommonPrefixes>
  <CommonPrefixes><Prefix>marvel/a/b/</Prefix></CommonPrefixes>
  <CommonPrefixes><Prefix>other/</Prefix></CommonPrefixes>
  <CommonPrefixes><Prefix>marvel/../</Prefix></CommonPrefixes>`);

const page2 = listing(`
  <IsTruncated>false</IsTruncated>
  <Contents><Key>marvel/Spider-Man 1.cbz</Key><Size>50000000</Size></Contents>`);

afterEach(() => vi.unstubAllGlobals());

describe("ListObjectsV2", () => {
	it("keeps only what lies directly under the prefix and reads the continuation token", () => {
		const parsed = parseListObjects(page1, false, "marvel/");
		expect(parsed.folders).toEqual(["marvel/annuals/"]);
		expect(parsed.files.map((f) => f.key)).toEqual([
			"marvel/Spider-Man 10.cbz",
			"marvel/Spider-Man 2.cbz",
			"marvel/notes.txt.bak",
		]);
		expect(parsed.next).toBe("tok/en+1=");
		expect(parseListObjects(page2, false, "marvel/").next).toBeNull();
	});

	it("refuses a cut-off, a DOCTYPE or a wrong root", () => {
		expect(() => parseListObjects(page1, true, "marvel/")).toThrow("SOURCE_ANSWER_TOO_LARGE");
		expect(() =>
			parseListObjects(`<!DOCTYPE x [<!ENTITY e "e">]>${listing("")}`, false, ""),
		).toThrow("SOURCE_BAD_ANSWER");
		expect(() => parseListObjects("<Error><Code>AccessDenied</Code></Error>", false, "")).toThrow(
			"SOURCE_BAD_ANSWER",
		);
	});

	it("builds a one-level listing URL with the token encoded and keys encoded per segment", () => {
		expect(listFolderUrl(config, "marvel/", "tok/en+1=")).toBe(
			"https://comics.acc.r2.cloudflarestorage.com/?continuation-token=tok%2Fen%2B1%3D&delimiter=%2F&list-type=2&max-keys=1000&prefix=marvel%2F",
		);
		expect(objectUrl({ ...config, pathStyle: true }, "marvel/Spider Man #1.cbz")).toBe(
			"https://acc.r2.cloudflarestorage.com/comics/marvel/Spider%20Man%20%231.cbz",
		);
	});

	it("names the bucket in the path for an IP or localhost endpoint, even with path-style off", () => {
		const minio = { ...config, endpoint: "http://192.168.1.20:9000", pathStyle: false };
		expect(objectUrl(minio, "a.cbz")).toBe("http://192.168.1.20:9000/comics/a.cbz");
		expect(listFolderUrl({ ...minio, endpoint: "http://localhost:9000" }, "", null)).toBe(
			"http://localhost:9000/comics?delimiter=%2F&list-type=2&max-keys=1000",
		);
	});

	it("names the reason of an S3 error answer", () => {
		expect(s3ErrorCode(403, "<Error><Code>SignatureDoesNotMatch</Code></Error>")).toBe(
			"SOURCE_LOGIN_REJECTED",
		);
		expect(s3ErrorCode(403, "<Error><Code>AccessDenied</Code></Error>")).toBe(
			"SOURCE_NO_PERMISSION",
		);
		expect(s3ErrorCode(404, "<Error><Code>NoSuchBucket</Code></Error>")).toBe("SOURCE_NOT_FOUND");
		expect(s3ErrorCode(503, "")).toBe("SOURCE_UNREACHABLE");
	});
});

describe("an S3 source", () => {
	it("lists signed with GET, folders first and files in natural order, books only", async () => {
		const fetch = vi.fn(async () => new Response(page1, { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const source = s3Source("c1", config, () => new Date("2026-11-30T12:00:00Z"));
		const page = await source.list(source.root);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toContain("prefix=marvel%2F");
		expect(init.method).toBe("GET");
		expect((init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256 /);
		expect(page.entries.map((e) => e.name)).toEqual([
			"annuals",
			"Spider-Man 2.cbz",
			"Spider-Man 10.cbz",
		]);
		expect(page.entries[1]).toMatchObject({
			size: 51000000,
			sourcePath: "marvel/Spider-Man 2.cbz",
		});
		expect(page.cursor).toBe("tok/en+1=");
	});

	it("never browses or reads above the connection's folder", async () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		const source = s3Source("c1", config);
		await expect(source.list("dc/")).rejects.toThrow("SOURCE_REFUSED");
		const outside = {
			kind: "file",
			key: "x",
			name: "x.cbz",
			size: 1,
			sourcePath: "dc/x.cbz",
			href: "dc/x.cbz",
		} as StorageFile;
		await expect(source.download(outside, { maxBytes: 10 })).rejects.toThrow("SOURCE_REFUSED");
		const climbing = { ...outside, key: "marvel/../dc/x.cbz", sourcePath: "marvel/../dc/x.cbz" };
		await expect(source.download(climbing, { maxBytes: 10 })).rejects.toThrow("SOURCE_REFUSED");
		await expect(source.list("marvel/../")).rejects.toThrow("SOURCE_REFUSED");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("says the login was turned down for a bad signature", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () => new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 }),
			),
		);
		await expect(s3Source("c1", config).list("marvel/")).rejects.toThrow("SOURCE_LOGIN_REJECTED");
	});
});

describe("a watched S3 folder (LESE-270.6)", () => {
	const source = s3Source("c1", config);

	it("keeps a folder inside the prefix as a path and finds it again", () => {
		expect(source.folderPath("marvel/annuals/")).toBe("marvel/annuals/");
		expect(source.folderAt("marvel/annuals/")).toBe("marvel/annuals/");
	});

	it("keeps the root as a path too, so its collection is found again and can be watched (LESE-335)", () => {
		expect(source.folderPath("marvel/")).toBe("marvel/");
		expect(source.folderAt("marvel/")).toBe("marvel/");
		const bucket = s3Source("c1", { ...config, prefix: "" });
		expect(bucket.folderPath("")).toBe("/");
		expect(bucket.folderAt("/")).toBe("");
		expect(source.folderAt("/")).toBeNull();
	});

	it("keeps no path for a folder outside the prefix or one with dot segments", () => {
		expect(source.folderPath("other/")).toBeNull();
		expect(source.folderPath("marvel/../")).toBeNull();
		expect(source.folderAt("other/")).toBeNull();
		expect(source.folderAt("marvel/../dc/")).toBeNull();
	});
});

describe("a folder's size and book count (LESE-363)", () => {
	it("counts every key below the folder at any depth, books only for the count", () => {
		const parsed = parseKeysBelow(page1, false, "marvel/");
		expect(parsed.files).toEqual([
			{ key: "marvel/Spider-Man 10.cbz", size: 52000000 },
			{ key: "marvel/Spider-Man 2.cbz", size: 51000000 },
			{ key: "marvel/notes.txt.bak", size: 10 },
			{ key: "marvel/deep/inside.cbz", size: 1 },
		]);
		expect(parsed.next).toBe("tok/en+1=");
	});

	it("lists recursively, page by page, and sums the folder", async () => {
		const fetch = vi
			.fn()
			.mockImplementationOnce(async () => new Response(page1, { status: 200 }))
			.mockImplementationOnce(async () => new Response(page2, { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const source = s3Source("c1", config);
		const stats = await source.folderStats?.("marvel/");
		expect(stats).toEqual({ bytes: 153000011, books: 4, more: false });
		const urls = fetch.mock.calls.map(([url]) => String(url));
		expect(urls[0]).not.toContain("delimiter");
		expect(urls[1]).toContain("continuation-token=tok%2Fen%2B1%3D");
	});

	it("stops after a few pages and says there are more", async () => {
		const fetch = vi.fn(async () => new Response(page1, { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const stats = await s3Source("c1", config).folderStats?.("marvel/");
		expect(fetch).toHaveBeenCalledTimes(FOLDER_STATS_MAX_PAGES);
		expect(stats).toMatchObject({ books: 3 * FOLDER_STATS_MAX_PAGES, more: true });
	});

	it("never counts above the connection's folder", async () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		await expect(s3Source("c1", config).folderStats?.("dc/")).rejects.toThrow("SOURCE_REFUSED");
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("whole-file hashes outside Android (LESE-425)", () => {
	it("are not offered: the JS ranged read fingerprints the file", () => {
		expect(s3Source("c1", config).hashFile).toBeUndefined();
	});
});
