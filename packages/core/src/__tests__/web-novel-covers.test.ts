import { describe, expect, it } from "vitest";
import { webNovelCoverProvider } from "../web-novel-covers";

describe("webNovelCoverProvider", () => {
	it("names the provider of a cover host and its subdomains", () => {
		expect(webNovelCoverProvider("https://www.royalroadcdn.com/public/covers/1.jpg")).toBe(
			"royalroad",
		);
		expect(webNovelCoverProvider("https://cdn.scribblehub.com/images/x.jpg")).toBe("scribblehub");
	});

	it("refuses other hosts, look-alike hosts and plain http", () => {
		expect(webNovelCoverProvider("https://evilroyalroad.com/x.jpg")).toBeNull();
		expect(webNovelCoverProvider("http://royalroad.com/x.jpg")).toBeNull();
		expect(webNovelCoverProvider("https://archiveofourown.org/x.jpg")).toBeNull();
		expect(webNovelCoverProvider("not a url")).toBeNull();
	});
});
