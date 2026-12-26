import { describe, expect, it } from "vitest";
import { webNovelCoverKey, webNovelCoverUrl, webNovelCoverUrlOf } from "../web-novel-covers.js";

const RR_COVER =
	"https://www.royalroadcdn.com/public/covers-full/12345-a-story.jpg?time=1700000000";

describe("webNovelCoverUrl", () => {
	it("takes a cover on its provider's cover hosts", () => {
		expect(webNovelCoverUrl("royalroad", RR_COVER)).toBe(RR_COVER);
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

describe("webNovelCoverUrlOf", () => {
	it("reads the URL back from its cache key", async () => {
		expect(await webNovelCoverUrlOf(webNovelCoverKey("royalroad", RR_COVER))).toBe(RR_COVER);
	});

	it("refuses a key whose URL is off its provider's hosts, and catalog book ids", async () => {
		expect(await webNovelCoverUrlOf(webNovelCoverKey("wuxiaworld", RR_COVER))).toBeNull();
		expect(await webNovelCoverUrlOf("gutenberg:84")).toBeNull();
	});
});
