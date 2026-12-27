import { describe, expect, it } from "vitest";
import { plainText } from "../utils/plain-text";

describe("plainText (LESE-427)", () => {
	it("keeps paragraphs and decodes the entities ComicVine uses", () => {
		expect(plainText("<p>It&rsquo;s here &mdash; at last&hellip;</p><p>&lt;b&gt;</p>", 100)).toBe(
			"It\u2019s here \u2014 at last\u2026\n<b>",
		);
	});

	it("strips broken markup in linear time", () => {
		const started = performance.now();
		expect(plainText("<a".repeat(500_000), 100)).toBe("<a".repeat(50));
		expect(performance.now() - started).toBeLessThan(1000);
	});
});
