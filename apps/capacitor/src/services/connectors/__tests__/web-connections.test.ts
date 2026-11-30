import { WEB_S3_CONNECT_SRC, webS3ProviderOf } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftProblem } from "../connections";
import { testS3 } from "../s3";
import { webStore } from "../secure-store";
import type { OpdsConfig, S3Config } from "../types";
import { browserProblem, corsRuleFor, testS3InBrowser } from "../web-connections";

const s3: S3Config = {
	kind: "s3",
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

const opds: OpdsConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example/opds/v1.2/catalog",
	username: "",
	password: "",
	plainHttpConfirmed: false,
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the fixed browser providers (LESE-270.7)", () => {
	it("matches a subdomain of a listed provider only", () => {
		expect(webS3ProviderOf("acc.r2.cloudflarestorage.com")).toBe("Cloudflare R2");
		expect(webS3ProviderOf("s3.eu-central-003.backblazeb2.com")).toBe("Backblaze B2");
		expect(webS3ProviderOf("S3.EU-CENTRAL-1.WASABISYS.COM")).toBe("Wasabi");
		expect(webS3ProviderOf("s3.eu-central-1.wasabisys.com.")).toBeNull();
		expect(webS3ProviderOf("comics.s3.eu-west-1.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("evilamazonaws.com")).toBeNull();
		expect(webS3ProviderOf("amazonaws.com.evil.example")).toBeNull();
		expect(webS3ProviderOf("minio.local")).toBeNull();
	});

	it("lists exactly those providers as https wildcards", () => {
		expect(WEB_S3_CONNECT_SRC).toEqual([
			"https://*.r2.cloudflarestorage.com",
			"https://*.backblazeb2.com",
			"https://*.wasabisys.com",
			"https://*.amazonaws.com",
		]);
	});
});

describe("connections in the browser", () => {
	it("refuses OPDS, plain http and a host outside the list, with the Android hint", () => {
		expect(browserProblem(opds)).toMatchObject({ part: "address", detail: /Android app/ });
		expect(
			browserProblem({ ...s3, endpoint: "http://acc.r2.cloudflarestorage.com" }),
		).toMatchObject({ part: "address", detail: /https only/ });
		expect(browserProblem({ ...s3, endpoint: "https://minio.example" })).toMatchObject({
			part: "address",
			detail: /Cloudflare R2, Backblaze B2, Wasabi, AWS S3\. This host works in the Android app/,
		});
		expect(
			browserProblem({ ...s3, endpoint: "https://acc.r2.cloudflarestorage.com:8443" }),
		).toMatchObject({ part: "address", detail: /Android app/ });
		expect(browserProblem(s3)).toBeNull();
	});

	it("applies to the draft in the browser only", () => {
		const minio = { ...s3, endpoint: "https://minio.example" };
		expect(draftProblem(minio, true)).toMatchObject({ part: "address" });
		expect(draftProblem(minio, false)).toBeNull();
		expect(draftProblem(opds, true)).toMatchObject({ detail: /Android app/ });
	});

	it("shows a read-only CORS rule for this site", () => {
		const [rule] = JSON.parse(corsRuleFor("https://lesefluss.app"));
		expect(rule.AllowedOrigins).toEqual(["https://lesefluss.app"]);
		expect(rule.AllowedMethods).toEqual(["GET", "HEAD"]);
		expect(rule.AllowedHeaders).toEqual(
			expect.arrayContaining(["authorization", "range", "x-amz-content-sha256", "x-amz-date"]),
		);
		expect(rule.ExposeHeaders).toEqual(expect.arrayContaining(["Content-Range", "Content-Length"]));
	});
});

describe("the browser's connection test", () => {
	const listing = (keys: string[]) =>
		new Response(
			`<ListBucketResult><KeyCount>${keys.length}</KeyCount>${keys
				.map((k) => `<Contents><Key>${k}</Key><Size>10</Size></Contents>`)
				.join("")}</ListBucketResult>`,
		);

	it("reports CORS when the bucket answers but hides the answer", async () => {
		const fetch = vi.fn(async (_url: string, init: RequestInit) => {
			if (init.mode === "no-cors") return new Response(null);
			throw new TypeError("Failed to fetch");
		});
		vi.stubGlobal("fetch", fetch);
		expect(await testS3(s3, new Date(), true)).toMatchObject({
			ok: false,
			part: "cors",
			detail: /CORS rule/,
		});
		const probe = fetch.mock.calls[1]?.[1] as RequestInit;
		// A browser fails a no-cors probe with any other redirect mode.
		expect(probe).toMatchObject({
			method: "GET",
			mode: "no-cors",
			credentials: "omit",
			redirect: "follow",
		});
		expect(probe.headers).toBeUndefined();
	});

	it("reports the address when nothing answers at all", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			}),
		);
		expect(await testS3(s3, new Date(), true)).toMatchObject({ ok: false, part: "address" });
	});

	it("reports CORS when the listing works but a ranged read is hidden", async () => {
		const fetch = vi.fn(async (url: string, _init: RequestInit) =>
			url.includes("list-type=2") ? listing(["a.cbz"]) : new Response("x", { status: 206 }),
		);
		vi.stubGlobal("fetch", fetch);
		expect(await testS3InBrowser(s3)).toMatchObject({ ok: false, part: "cors", detail: /Range/ });
		const read = fetch.mock.calls.at(-1)?.[1] as RequestInit;
		expect(read.method).toBe("GET");
		expect(new Headers(read.headers).get("range")).toBe("bytes=0-0");
	});

	it("reports CORS when the listing works but the ranged read's preflight is refused", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (url.includes("list-type=2")) return listing(["a.cbz"]);
				throw new TypeError("Failed to fetch");
			}),
		);
		expect(await testS3InBrowser(s3)).toMatchObject({ ok: false, part: "cors", detail: /Range/ });
	});

	it("passes when the ranged read shows its Content-Range", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) =>
				url.includes("list-type=2")
					? listing(["a.cbz"])
					: new Response("x", { status: 206, headers: { "content-range": "bytes 0-0/10" } }),
			),
		);
		expect(await testS3InBrowser(s3)).toMatchObject({ ok: true });
	});

	it("tells a key that may list but not read apart", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) =>
				url.includes("list-type=2")
					? listing(["a.cbz"])
					: new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
			),
		);
		expect(await testS3InBrowser(s3)).toMatchObject({ ok: false, part: "permission" });
	});
});

function area(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		key: (i) => [...map.keys()][i] ?? null,
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => void map.set(k, v),
		removeItem: (k) => void map.delete(k),
		clear: () => map.clear(),
	};
}

describe("keys in the browser", () => {
	it("keeps keys for the tab only unless remembered", async () => {
		const tab = area();
		const kept = area();
		const store = webStore(tab, kept);
		await store.setRemembered("connector:a", "secret-a", false);
		expect(kept.length).toBe(0);
		expect(await store.isRemembered("connector:a")).toBe(false);
		// A new tab: only what was remembered is there.
		expect((await webStore(area(), kept).get({ key: "connector:a" })).value).toBeNull();

		await store.setRemembered("connector:a", "secret-a", true);
		expect(await store.isRemembered("connector:a")).toBe(true);
		expect((await webStore(area(), kept).get({ key: "connector:a" })).value).toBe("secret-a");
	});

	it("drops the remembered copy when saved again without remember, and on forget", async () => {
		const tab = area();
		const kept = area();
		const store = webStore(tab, kept);
		await store.setRemembered("connector:a", "v1", true);
		await store.setRemembered("connector:a", "v2", false);
		expect(kept.length).toBe(0);
		await store.setRemembered("connector:a", "v3", true);
		await store.remove({ key: "connector:a" });
		expect((await store.get({ key: "connector:a" })).value).toBeNull();
		expect(tab.length + kept.length).toBe(0);
	});

	it("clears only its own keys", async () => {
		const tab = area();
		const kept = area();
		kept.setItem("theme", "dark");
		const store = webStore(tab, kept);
		await store.setRemembered("connector:a", "v", true);
		await store.clear();
		expect(kept.getItem("theme")).toBe("dark");
		expect(kept.length).toBe(1);
		expect(tab.length).toBe(0);
	});

	it("falls back to memory when the browser keeps no storage", async () => {
		const store = webStore(null, null);
		await store.setRemembered("connector:a", "v", true);
		expect((await store.get({ key: "connector:a" })).value).toBe("v");
		expect(await store.isRemembered("connector:a")).toBe(false);
	});
});
