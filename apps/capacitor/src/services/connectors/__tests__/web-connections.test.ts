import { WEB_S3_CONNECT_SRC, webS3ProviderOf } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftProblem } from "../connections";
import { testS3 } from "../s3";
import { dropKeysOfEndedTab, RELOAD_GRACE_MS, webStore } from "../secure-store";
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
		expect(webS3ProviderOf("s3.eu-west-1.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("my.comics.s3.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("s3.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("s3.dualstack.us-east-2.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("comics.s3.dualstack.us-east-2.amazonaws.com")).toBe("AWS S3");
		expect(webS3ProviderOf("s3.mars-north-1.amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("sqs.us-east-1.amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("lambda.eu-west-1.amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("x.execute-api.eu-west-1.amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("amazonaws.com")).toBeNull();
		expect(webS3ProviderOf("evilamazonaws.com")).toBeNull();
		expect(webS3ProviderOf("amazonaws.com.evil.example")).toBeNull();
		expect(webS3ProviderOf("minio.local")).toBeNull();
	});

	it("lists exactly those providers over https, AWS by its S3 hosts only", () => {
		expect(WEB_S3_CONNECT_SRC.slice(0, 5)).toEqual([
			"https://*.r2.cloudflarestorage.com",
			"https://*.backblazeb2.com",
			"https://*.wasabisys.com",
			"https://s3.amazonaws.com",
			"https://*.s3.amazonaws.com",
		]);
		expect(WEB_S3_CONNECT_SRC).toEqual(
			expect.arrayContaining([
				"https://s3.eu-central-1.amazonaws.com",
				"https://*.s3.eu-central-1.amazonaws.com",
				"https://s3.dualstack.eu-central-1.amazonaws.com",
				"https://*.s3.dualstack.eu-central-1.amazonaws.com",
			]),
		);
		expect(WEB_S3_CONNECT_SRC.filter((source) => !source.endsWith(".amazonaws.com"))).toEqual([
			"https://*.r2.cloudflarestorage.com",
			"https://*.backblazeb2.com",
			"https://*.wasabisys.com",
		]);
		const awsRegions = WEB_S3_CONNECT_SRC.filter((source) =>
			/^https:\/\/s3\.[a-z]{2}-[a-z]+-\d\.amazonaws\.com$/.test(source),
		).length;
		expect(awsRegions).toBeGreaterThan(20);
		expect(WEB_S3_CONNECT_SRC).toHaveLength(3 + 2 + 4 * awsRegions);
		for (const source of WEB_S3_CONNECT_SRC) {
			expect(source).toMatch(/^https:\/\/(\*\.)?[a-z0-9.-]+$/);
			if (source.endsWith(".amazonaws.com")) {
				expect(source).toMatch(
					/^https:\/\/(\*\.)?s3\.(dualstack\.)?([a-z0-9-]+\.)?amazonaws\.com$/,
				);
			}
		}
	});
});

describe("connections in the browser", () => {
	it("refuses OPDS, plain http and a host outside the list, with the Android hint", () => {
		expect(browserProblem(opds)).toMatchObject({
			part: "address",
			detail: /Android and desktop apps/,
		});
		expect(
			browserProblem({ ...s3, endpoint: "http://acc.r2.cloudflarestorage.com" }),
		).toMatchObject({ part: "address", detail: /https only/ });
		expect(browserProblem({ ...s3, endpoint: "https://minio.example" })).toMatchObject({
			part: "address",
			detail:
				/Cloudflare R2, Backblaze B2, Wasabi, AWS S3\. This host works in the Android and desktop apps/,
		});
		expect(
			browserProblem({ ...s3, endpoint: "https://acc.r2.cloudflarestorage.com:8443" }),
		).toMatchObject({ part: "address", detail: /Android and desktop apps/ });
		expect(browserProblem(s3)).toBeNull();
		expect(browserProblem({ ...s3, endpoint: "https://s3.eu-central-1.amazonaws.com" })).toBeNull();
		expect(
			browserProblem({ ...s3, endpoint: "https://sts.eu-central-1.amazonaws.com" }),
		).toMatchObject({ part: "address", detail: /Android and desktop apps/ });
	});

	it("applies to the draft in the browser only", () => {
		const minio = { ...s3, endpoint: "https://minio.example" };
		expect(draftProblem(minio, true)).toMatchObject({ part: "address" });
		expect(draftProblem(minio, false)).toBeNull();
		expect(draftProblem(opds, true)).toMatchObject({ detail: /Android and desktop apps/ });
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

	it("tests the ranged read on a file one folder down when the prefix holds folders only", async () => {
		const reads: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url.includes("list-type=2")) {
					return new URL(url).searchParams.get("prefix") === "series/"
						? listing(["series/a.cbz"])
						: new Response(
								"<ListBucketResult><KeyCount>1</KeyCount><CommonPrefixes><Prefix>series/</Prefix></CommonPrefixes></ListBucketResult>",
							);
				}
				reads.push(new Headers(init?.headers).get("range") ?? "");
				return new Response("x", { status: 206 });
			}),
		);
		expect(await testS3InBrowser(s3)).toMatchObject({ ok: false, part: "cors", detail: /Range/ });
		expect(reads).toEqual(["bytes=0-0"]);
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

	it("keeps the tab's keys over a reload, never in a reopened or duplicated tab", async () => {
		const tabWith = (endedAt?: number) => {
			const tab = area();
			tab.setItem("lesefluss-key:connector:a", "secret-a");
			tab.setItem("theme", "dark");
			if (endedAt !== undefined) tab.setItem("lesefluss-keys-page-ended-at", String(endedAt));
			return tab;
		};
		const now = 1_000_000;
		const reloaded = tabWith(now - 2_000);
		dropKeysOfEndedTab(reloaded, { now, wasDiscarded: false });
		expect(reloaded.getItem("lesefluss-key:connector:a")).toBe("secret-a");
		expect(reloaded.getItem("lesefluss-keys-page-ended-at")).toBeNull();

		const reopened = tabWith(now - RELOAD_GRACE_MS - 1);
		dropKeysOfEndedTab(reopened, { now, wasDiscarded: false });
		expect(reopened.getItem("lesefluss-key:connector:a")).toBeNull();
		expect(reopened.getItem("theme")).toBe("dark");

		// A duplicate copies a live tab's storage, which holds no stamp.
		const duplicated = tabWith();
		dropKeysOfEndedTab(duplicated, { now, wasDiscarded: false });
		expect(duplicated.getItem("lesefluss-key:connector:a")).toBeNull();

		const discarded = tabWith();
		dropKeysOfEndedTab(discarded, { now, wasDiscarded: true });
		expect(discarded.getItem("lesefluss-key:connector:a")).toBe("secret-a");
	});

	it("falls back to memory when the browser keeps no storage", async () => {
		const store = webStore(null, null);
		await store.setRemembered("connector:a", "v", true);
		expect((await store.get({ key: "connector:a" })).value).toBe("v");
		expect(await store.isRemembered("connector:a")).toBe(false);
	});
});
