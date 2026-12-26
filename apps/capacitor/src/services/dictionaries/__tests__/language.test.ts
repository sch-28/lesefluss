import { describe, expect, it } from "vitest";
import { languageFromName } from "../language";

describe("languageFromName", () => {
	it("reads the first language a dictionary's name names in English", () => {
		expect(languageFromName("English–German (FreeDict)")).toBe("en");
		expect(languageFromName("French-English")).toBe("fr");
	});

	it("leaves a name in another language to Any, whose first language may be the target", () => {
		expect(languageFromName("Wörterbuch Englisch-Deutsch")).toBeNull();
	});

	it("says nothing for a name without a language", () => {
		expect(languageFromName("Test Dictionary")).toBeNull();
		expect(languageFromName("Obst")).toBeNull();
	});
});
