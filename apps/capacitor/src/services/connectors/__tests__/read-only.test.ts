import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { opdsSource } from "../opds-source";
import { s3Source } from "../s3-source";
import type { StorageFile } from "../storage-source";

const DIR = join(__dirname, "..");
const PLUGIN = join(
	__dirname,
	"../../../../android/app/src/main/java/app/lesefluss/ConnectorHttpPlugin.java",
);
const WRITE_METHODS = /\b(POST|PUT|DELETE|PATCH)\b/;

afterEach(() => vi.unstubAllGlobals());

describe("connectors only ever read", () => {
	it("name no writing HTTP method anywhere in the connector code", () => {
		const sources = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
		expect(sources.length).toBeGreaterThan(5);
		for (const name of sources) {
			const text = readFileSync(join(DIR, name), "utf8");
			expect(WRITE_METHODS.test(text), name).toBe(false);
			for (const [, method] of text.matchAll(/method:\s*"([A-Z]+)"/g))
				expect(["GET", "HEAD"]).toContain(method);
		}
	});

	it("send no request body and name no writing method in the Android plugin", () => {
		const java = readFileSync(PLUGIN, "utf8");
		// OkHttp sends POST, PUT or PATCH only with a RequestBody, which the plugin never makes.
		expect(java).not.toContain("RequestBody");
		expect(java).not.toMatch(/\.(post|patch)\(/);
		expect(WRITE_METHODS.test(java.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ""))).toBe(false);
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
		expect(methods.length).toBeGreaterThanOrEqual(6);
		expect(new Set(methods)).toEqual(new Set(["GET", "HEAD"]));
	});
});
