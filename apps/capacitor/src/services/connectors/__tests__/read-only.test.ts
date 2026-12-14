import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { opdsSource } from "../opds-source";
import { fingerprintRemoteFile, openStreamedFile } from "../remote-file";
import { s3Source } from "../s3-source";
import type { StorageFile } from "../storage-source";

const DIR = join(__dirname, "..");
const PLUGIN = join(
	__dirname,
	"../../../../android/app/src/main/java/app/lesefluss/ConnectorHttpPlugin.java",
);
const WRITE_METHODS = /\b(POST|PUT|DELETE|PATCH)\b/;

/**
 * The write path (LESE-397.1) and the texts that name it: storing books in
 * the user's own S3 folder is sent from connector-write.ts only, and the
 * storing test and the CORS rule for it only name its methods.
 */
const WRITE_PATH = new Set(["connector-write.ts", "write-access.ts", "web-connections.ts"]);
const CORE_WRITE_PATH = "packages/core/src/connectors/s3-write.ts";

vi.mock("../secrets", async (importOriginal) => ({
	...(await importOriginal<typeof import("../secrets")>()),
	loadConnectorConfig: async (id: string) => (id === "c1" ? S3_CONFIG : OPDS_CONFIG),
}));

const { keepBookOffline } = await import("../streamed-book");
const { listAllFiles } = await import("../storage-import");

const S3_CONFIG = {
	kind: "s3" as const,
	endpoint: "https://s3.example.com",
	region: "auto",
	bucket: "b",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "secretsecretsecret",
	plainHttpConfirmed: false,
};

const OPDS_CONFIG = {
	kind: "opds" as const,
	catalogUrl: "https://komga.example/opds",
	username: "u",
	password: "p",
	plainHttpConfirmed: false,
};

const STREAMED_BOOK = {
	id: "b1",
	title: "A",
	positionUnit: "page",
	deleted: false,
	sourcePath: "a.pdf",
	wordCount: 3000,
	originalFormat: null,
	fileFormat: "txt",
};

afterEach(() => vi.unstubAllGlobals());

describe("connectors only ever read, outside the write path", () => {
	it("name no writing HTTP method anywhere else in the connector code", () => {
		const sources = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
		expect(sources.length).toBeGreaterThan(5);
		for (const name of sources) {
			const text = readFileSync(join(DIR, name), "utf8");
			if (!WRITE_PATH.has(name)) expect(WRITE_METHODS.test(text), name).toBe(false);
			if (name === "connector-write.ts") continue;
			for (const [, method] of text.matchAll(/method:\s*"([A-Z]+)"/g))
				expect(["GET", "HEAD"]).toContain(method);
			// The texts that name the write methods send nothing themselves.
			if (WRITE_PATH.has(name)) expect(text, name).not.toMatch(/fetch\(|native\b/);
		}
	});

	it("name no writing method in the desktop's transport or the shared signing either", () => {
		const repo = join(__dirname, "../../../../../..");
		const files = [
			"apps/desktop/src/main/connector-http.ts",
			"apps/desktop/src/main/connectors.ts",
			...readdirSync(join(repo, "packages/core/src/connectors"))
				.filter((f) => f.endsWith(".ts"))
				.map((f) => `packages/core/src/connectors/${f}`)
				.filter((f) => f !== CORE_WRITE_PATH),
		];
		expect(files).not.toContain(CORE_WRITE_PATH);
		for (const file of files) {
			expect(WRITE_METHODS.test(readFileSync(join(repo, file), "utf8")), file).toBe(false);
		}
	});

	it("send no request body and name no writing method in the Android plugin outside write", () => {
		const java = readFileSync(PLUGIN, "utf8")
			.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")
			.replace(/^import .*$/gm, "");
		const start = java.indexOf("public void write(PluginCall call)");
		const end = java.indexOf("public void cancelDownload(PluginCall call)");
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const reads = java.slice(0, start) + java.slice(end);
		// OkHttp sends POST, PUT or PATCH only with a RequestBody, which no read makes.
		expect(reads).not.toContain("RequestBody");
		expect(reads).not.toMatch(/\.(post|patch)\(/);
		expect(WRITE_METHODS.test(reads)).toBe(false);
		expect(java.slice(start, end)).not.toContain("PATCH");
	});

	it("send only GET and HEAD while browsing, searching, sizing and downloading", async () => {
		const methods: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string, init?: RequestInit) => {
				methods.push(init?.method ?? "GET");
				return new Response("<feed xmlns='http://www.w3.org/2005/Atom'/>", { status: 200 });
			}),
		);
		const file: StorageFile = {
			kind: "file",
			key: "k",
			name: "a.epub",
			size: null,
			sourcePath: "a.epub",
			href: "a.epub",
		};
		const s3 = s3Source("c1", {
			kind: "s3",
			endpoint: "https://s3.example.com",
			region: "auto",
			bucket: "b",
			prefix: "",
			pathStyle: true,
			accessKeyId: "AKIDEXAMPLE",
			secretAccessKey: "secretsecretsecret",
			plainHttpConfirmed: false,
		});
		await s3.list("").catch(() => {});
		await s3.sizeOf(file).catch(() => {});
		await s3.download(file, { maxBytes: 100 }).catch(() => {});
		const opds = opdsSource("c2", {
			kind: "opds",
			catalogUrl: "https://komga.example/opds",
			username: "u",
			password: "p",
			plainHttpConfirmed: false,
		});
		await opds.list(opds.root).catch(() => {});
		await opds.searchLocation("x").catch(() => {});
		await opds.sizeOf({ ...file, href: "https://komga.example/opds/f" });
		await opds
			.download({ ...file, href: "https://komga.example/opds/f" }, { maxBytes: 100 })
			.catch(() => {});
		const range = { offset: 0, length: 10 };
		await s3.readBytes("a.epub", { range, maxBytes: 10 }).catch(() => {});
		await opds.readBytes("https://komga.example/opds/f", { range, maxBytes: 10 }).catch(() => {});
		await openStreamedFile(s3, file).catch(() => {});
		await keepBookOffline({
			...STREAMED_BOOK,
			sourceConnectorId: "c1",
		} as Parameters<typeof keepBookOffline>[0]).catch(() => {});
		// File location's check and a watched folder's look (LESE-270.5, 270.6).
		await fingerprintRemoteFile(s3, file).catch(() => {});
		await fingerprintRemoteFile(opds, { ...file, href: "https://komga.example/opds/f" }).catch(
			() => {},
		);
		const s3Folder = s3.folderAt("comics/");
		const opdsFolder = opds.folderAt("/opds/series/1");
		expect(s3Folder).not.toBeNull();
		expect(opdsFolder).not.toBeNull();
		await listAllFiles(s3, s3Folder ?? "").catch(() => {});
		await listAllFiles(opds, opdsFolder ?? "").catch(() => {});
		expect(methods.length).toBeGreaterThanOrEqual(13);
		expect(new Set(methods)).toEqual(new Set(["GET", "HEAD"]));
	});

	it("stream a file with ranged GETs only, from both kinds of storage", async () => {
		const seen: Array<{ method: string; range: string | null }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string, init?: RequestInit) => {
				const range = new Headers(init?.headers).get("range");
				seen.push({ method: init?.method ?? "GET", range });
				const [from, to] = (range ?? "bytes=0-9").slice(6).split("-").map(Number);
				const body = new Uint8Array(to - from + 1);
				return new Response(body, {
					status: 206,
					headers: { "content-range": `bytes ${from}-${to}/1000000` },
				});
			}),
		);
		const s3 = s3Source("c1", S3_CONFIG);
		const opds = opdsSource("c2", OPDS_CONFIG);
		for (const source of [s3, opds]) {
			const path = source.kind === "s3" ? "a.pdf" : "f#id";
			const file = source.fileAt(path, "a.pdf");
			expect(file).not.toBeNull();
			if (!file) continue;
			const answer = await source.readBytes(file.href, {
				range: { offset: 100, length: 50 },
				maxBytes: 50,
			});
			expect(answer.status).toBe(206);
			expect(answer.bytes.byteLength).toBe(50);
		}
		expect(seen.map((r) => r.method)).toEqual(["GET", "GET"]);
		expect(seen.map((r) => r.range)).toEqual(["bytes=100-149", "bytes=100-149"]);
	});
});
