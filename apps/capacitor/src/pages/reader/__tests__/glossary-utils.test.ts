import { describe, expect, it } from "vitest";
import { buildLabelRegex } from "../glossary-utils";

describe("buildLabelRegex", () => {
	const mentions = (text: string, labels: string[]) => text.match(buildLabelRegex(labels, "gi"));

	it("takes the longer label where two fit, in any order", () => {
		expect(mentions("Rose Bennet met Rose.", ["Rose", "Rose Bennet"])).toEqual([
			"Rose Bennet",
			"Rose",
		]);
	});

	it("matches whole words and reads a label's own punctuation as text", () => {
		expect(mentions("Annabel and Ann", ["Ann"])).toEqual(["Ann"]);
		expect(mentions("JxR and J.R. left", ["J.R"])).toEqual(["J.R"]);
	});
});
