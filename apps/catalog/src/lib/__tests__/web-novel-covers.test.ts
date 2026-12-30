import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	WEB_NOVEL_COVER_HOSTS,
	webNovelCoverKey,
	webNovelCoverUrl,
	webNovelCoverUrlOf,
} from "../web-novel-covers.js";

const RR_COVER_PATH = "https://www.royalroadcdn.com/public/covers-full/12345-a-story.jpg";
const RR_COVER = `${RR_COVER_PATH}?time=1700000000`;

describe("webNovelCoverUrl", () => {
	it("takes a cover on its provider's cover hosts", () => {
		expect(webNovelCoverUrl("royalroad", RR_COVER)).toBe(RR_COVER_PATH);
		expect(webNovelCoverUrl("scribblehub", "https://cdn.scribblehub.com/images/24/x.jpg")).toBe(
			"https://cdn.scribblehub.com/images/24/x.jpg",
		);
		expect(webNovelCoverUrl("wuxiaworld", "https://cdn.wuxiaworld.com/covers/a.jpg#x")).toBe(
			"https://cdn.wuxiaworld.com/covers/a.jpg",
		);
	});

	it.each([
		["an unknown provider", "ao3", RR_COVER],
		["another provider's host", "scribblehub", RR_COVER],
		[
			"a host that only ends like an allowed one",
			"royalroad",
			"https://evilroyalroadcdn.com/a.jpg",
		],
		["plain http", "royalroad", "http://www.royalroadcdn.com/a.jpg"],
		["credentials", "royalroad", "https://user:pw@www.royalroadcdn.com/a.jpg"],
		["a port", "royalroad", "https://www.royalroadcdn.com:8443/a.jpg"],
		["no URL", "royalroad", "not a url"],
		["an over-long URL", "royalroad", `https://www.royalroadcdn.com/${"a".repeat(1100)}`],
		["an inherited object key", "constructor", RR_COVER],
	])("refuses %s", (_case, provider, url) => {
		expect(webNovelCoverUrl(provider, url)).toBeNull();
	});
});

describe("webNovelCoverUrl cache keys", () => {
	it("keys one cover the same whatever its cache buster", () => {
		const key = (url: string) =>
			webNovelCoverKey("royalroad", webNovelCoverUrl("royalroad", url) ?? "");
		expect(key(RR_COVER)).toBe(key(`${RR_COVER_PATH}?time=1800000000`));
		expect(key(RR_COVER)).toBe(`web:royalroad:${RR_COVER_PATH}`);
	});
});

describe("WEB_NOVEL_COVER_HOSTS", () => {
	it("matches the list in packages/core the app reads", () => {
		const core = readFileSync(
			new URL("../../../../../packages/core/src/web-novel-covers.ts", import.meta.url),
			"utf8",
		);
		for (const [provider, hosts] of Object.entries(WEB_NOVEL_COVER_HOSTS)) {
			expect(core).toContain(`\t${provider}: ${JSON.stringify(hosts).replaceAll(",", ", ")},`);
		}
		const coreProviders = [...core.matchAll(/^\t(\w+): \[/gm)].map((m) => m[1]);
		expect(coreProviders).toEqual(Object.keys(WEB_NOVEL_COVER_HOSTS));
	});
});

describe("webNovelCoverUrlOf", () => {
	it("reads the URL back from its cache key", async () => {
		expect(await webNovelCoverUrlOf(webNovelCoverKey("royalroad", RR_COVER_PATH))).toBe(
			RR_COVER_PATH,
		);
	});

	it("refuses a key whose URL is off its provider's hosts, and catalog book ids", async () => {
		expect(await webNovelCoverUrlOf(webNovelCoverKey("wuxiaworld", RR_COVER))).toBeNull();
		expect(await webNovelCoverUrlOf("gutenberg:84")).toBeNull();
	});
});
